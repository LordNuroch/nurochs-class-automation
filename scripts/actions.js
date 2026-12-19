/**
 * Using actions: self-applied effects go on automatically, and every Kineticist action gets a Use button on the
 * character sheet (the system only shows one for actions with a self-effect, a frequency or crafting).
 */

import { MOD, setting, t, warn, ctxOf } from "./core.js";

const SELF_EFFECT_TRAITS = () => CONFIG.PF2E?.effectTraits ?? {};

/** Apply an action's self-effect exactly like the card's "Apply Effect" button; returns the created effect */
export async function applySelfEffect(message) {
    const item = message.item;
    const actor = message.actor ?? item?.actor;
    const ref = item?.system?.selfEffect;
    if (!ref?.uuid || !actor?.isOwner) return null;
    if (message.flags?.[MOD]?.selfApplied) return null;
    let effect = null;
    try {
        effect = await fromUuid(ref.uuid);
    } catch {
        effect = null;
    }
    if (effect?.type !== "effect") return null;
    // Already on: a stance or the kinetic aura isn't stacked; a short effect (Weapon Infusion…) is replaced, so an
    // old or expired copy doesn't stop it going on again
    const copies = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === effect.uuid || (effect.sourceId && e.sourceId === effect.sourceId) || e.name === effect.name);
    if (copies.length) {
        const lasting = effect.system?.duration?.unit === "unlimited" || (item.system?.traits?.value ?? []).includes("stance") ||
            /^(?:stance|effect-kinetic-aura)/.test(effect.system?.slug ?? "") || /^Stance:/.test(effect.name ?? "");
        if (lasting && copies.some((e) => !e.isExpired)) return null;
        await actor.deleteEmbeddedDocuments("Item", copies.map((e) => e.id)).catch((err) => warn("Could not replace the old effect", err));
    }

    const traits = (item.system?.traits?.value ?? []).filter((tr) => tr in SELF_EFFECT_TRAITS());
    const token = message.token ?? actor.getActiveTokens?.(true, true)?.[0] ?? null;
    const source = foundry.utils.mergeObject(effect.toObject(), {
        _id: null,
        system: {
            context: {
                origin: { actor: actor.uuid, token: token?.uuid ?? null, item: item.uuid, spellcasting: null, rollOptions: item.getOriginData?.().rollOptions ?? [] },
                target: { actor: actor.uuid, token: token?.uuid ?? null },
                roll: null,
            },
            traits: { value: traits },
        },
    });
    foundry.utils.setProperty(source, "_stats.compendiumSource", effect.uuid);
    // Choices on the effect (the kinetic aura's size, Thermal Nimbus's damage type…) are asked here by the system
    const created = (await actor.createEmbeddedDocuments("Item", [source])) ?? [];
    if (!created.length) return null;

    // Same as the system: the card's button becomes "Effect applied"
    try {
        const container = document.createElement("div");
        container.innerHTML = message.content ?? "";
        const button = container.querySelector("button[data-action=applyEffect], button[data-action=apply-effect]");
        if (button) {
            const span = document.createElement("span");
            span.className = "effect-applied";
            const anchor = effect.toAnchor?.({ attrs: { draggable: "true" } })?.outerHTML ?? effect.name;
            span.innerHTML = game.i18n.format("PF2E.Item.Ability.SelfAppliedEffect.Applied", { effect: anchor });
            button.replaceWith(span);
        }
        await message.update({ content: container.innerHTML, [`flags.${MOD}.selfApplied`]: true });
    } catch (err) {
        warn("Could not update the card", err);
    }
    return created[0];
}

/** User's client: a card for one of their own actions with a self-effect was posted */
export async function onSelfEffectCard(message) {
    if (!setting("autoSelfEffects")) return null;
    if (ctxOf(message)?.type !== "self-effect") return null;
    return applySelfEffect(message);
}

/* -------------------------------------------- */
/*  Use buttons on the character sheet          */
/* -------------------------------------------- */

function glyphFor(item) {
    const type = item.system?.actionType?.value;
    if (type === "reaction") return "R";
    if (type === "free") return "F";
    const n = Number(item.system?.actions?.value) || 1;
    return String(Math.min(3, n));
}

function wantsUseButton(item) {
    if (!item || !["action", "feat"].includes(item.type)) return false;
    const traits = item.system?.traits?.value ?? [];
    if (!traits.includes("kineticist") && !traits.includes("impulse")) return false;
    return ["action", "reaction", "free"].includes(item.system?.actionType?.value);
}

export function addUseButtons(sheet, html) {
    if (!setting("useButtons")) return;
    const root = html instanceof HTMLElement ? html : html?.[0] ?? sheet?.element?.[0] ?? sheet?.element;
    const actor = sheet?.actor;
    if (!root?.querySelectorAll || !actor?.isOwner) return;
    for (const row of root.querySelectorAll("li.action.item[data-item-id]")) {
        const item = actor.items.get(row.dataset.itemId);
        if (!wantsUseButton(item)) continue;
        const group = row.querySelector(".button-group");
        if (!group || group.querySelector(".use-action")) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "use-action pnca-use";
        button.innerHTML = `<span>${game.i18n.localize("PF2E.Action.Use")}</span><span class="action-glyph">${glyphFor(item)}</span>`;
        button.dataset.tooltip = t("Use.Tooltip");
        button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            game.pf2e?.rollItemMacro?.(item.uuid, event);
        });
        group.append(button);
    }
}
