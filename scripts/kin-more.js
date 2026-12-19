/**
 * More Kineticist automation:
 * - Chain Infusion and Two-Element Infusion
 * - Start of turn: Sustain reminder (with Effortless Impulse), Imperious Aura, Magnetic Field's polarity
 * - Stances the system leaves to the table: Magnetic Field, Desert Wind, Air Shroud, Drowning Mist, and Assume
 *   Earth's Mantle with Armor in Earth
 * - The kinetic aura drawn on the map, and a warning before an overflow impulse ends an aura stance
 */

import {
    MOD, setting, t, warn, isActiveGM, ctxOf, esc, resolveTokens, postNote, tokenOf, roundKey, choose, confirmDialog,
    askOwner, onAsk, onGM, asGM, gridSize, gridDistance, tokenCenter, feetBetween, setConditionAtLeast, effectContext,
    isPlayerCreature, promptSave, applyRoll, splitAlter, subtractFrom, pendingTargets,
} from "./core.js";
import {
    slugOf, traitsOf, isImpulse, isUseCard, auraActive, stanceEffect, kineticistsOnScene, impulseDC, rollSaveFor,
    weaponInfusionEffect,
} from "./kineticist.js";

/** Nuroch's General Automations: the save, target and area engine */
const ENGINE = "nurochs-general-automations";
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const ELEMENT_COLORS = { air: 0xa8d8ff, earth: 0xa07040, fire: 0xff7a1a, metal: 0xb8c0c8, water: 0x2f8fe0, wood: 0x4caf50 };

const featOf = (actor, slug) => (actor?.itemTypes?.feat ?? []).find((f) => slugOf(f) === slug) ?? null;
const effectOf = (actor, slug) => (actor?.itemTypes?.effect ?? []).find((e) => slugOf(e) === slug && !e.isExpired) ?? null;
const radiusOf = (actor) => Number(actor?.flags?.system?.kineticist?.auraRadius) || 10;
const inAura = (kinToken, token, radius) => !!kinToken && !!token && feetBetween(tokenCenter(token), tokenCenter(kinToken)) <= radius;
const combatRound = () => (game.combat?.started ? game.combat.round : null);

/* ============================================================== */
/*  Infusions that change the next Elemental Blast                 */
/* ============================================================== */

const NEXT_BLAST = ["chain-infusion", "two-element-infusion"];

/** User's client: an infusion was used. Only the last one counts for the next blast */
export async function onInfusionUsed(card, item) {
    const slug = slugOf(item);
    const actor = card.actor ?? item.actor;
    if (!actor) return;
    if (NEXT_BLAST.includes(slug)) {
        if (slug === "chain-infusion" && !setting("kinChainInfusion")) return;
        if (slug === "two-element-infusion" && !setting("kinTwoElement")) return;
        const wi = weaponInfusionEffect(actor);
        if (wi) await wi.delete().catch(() => null);
        await actor.setFlag(MOD, "infusionNext", { kind: slug, card: card.id, round: roundKey() });
    } else if (slug === "weapon-infusion" && actor.getFlag(MOD, "infusionNext")) {
        await actor.unsetFlag(MOD, "infusionNext");
    }
}

/** User's client: their next action wasn't a blast, so the pending infusion is wasted */
export async function onOtherAction(message) {
    const actor = message.actor;
    const pending = actor?.getFlag?.(MOD, "infusionNext");
    if (!pending || pending.card === message.id) return;
    const ctx = ctxOf(message);
    const blast = (message.rolls ?? []).some((r) => r?.options?.action === "elemental-blast");
    if (blast) return;
    const isAction = isUseCard(message) || ["attack-roll", "spell-cast", "skill-check"].includes(ctx?.type) ||
        (!ctx && !!message.item && ["action", "feat", "spell"].includes(message.item.type));
    if (!isAction) return;
    if (NEXT_BLAST.includes(slugOf(message.item))) return;
    await actor.unsetFlag(MOD, "infusionNext").catch(() => null);
}

/** GM: an infusion left unused at the end of the turn is gone */
export async function onEndTurnInfusions(actor) {
    if (actor?.getFlag?.(MOD, "infusionNext")) await actor.unsetFlag(MOD, "infusionNext").catch(() => null);
}

let busy = false;

/**
 * Called by the Elemental Blast attack wrapper. Returns undefined when no Chain or Two-Element Infusion is pending
 * (the blast goes on normally), otherwise the result of the infused blast (null if cancelled).
 */
export async function infusedBlast(blast, params) {
    const actor = blast?.actor;
    if (busy || !actor) return undefined;
    const pending = actor.getFlag?.(MOD, "infusionNext");
    if (!pending) return undefined;
    await actor.unsetFlag(MOD, "infusionNext").catch(() => null);
    busy = true;
    try {
        if (pending.kind === "two-element-infusion") return await twoElementBlast(blast, params);
        if (pending.kind === "chain-infusion") return await chainBlast(blast, params);
    } finally {
        busy = false;
    }
    return undefined;
}

function freshBlast(actor, like) {
    const fresh = new game.pf2e.ElementalBlast(actor);
    if (like && fresh.actionCost !== like.actionCost) Object.defineProperty(fresh, "actionCost", { value: like.actionCost, configurable: true });
    return fresh;
}

/* ---------------- Two-Element Infusion ---------------- */

/** Make a blast count as both elements: best die and range, and the second element's trait (its crit effects too) */
export function applyTwoElement(blast, state) {
    const configs = blast?.configs ?? [];
    const main = configs.find((c) => c.element === state.primary);
    const other = configs.find((c) => c.element === state.secondary);
    if (!main || !other) return false;
    main.dieFaces = Math.max(Number(main.dieFaces) || 6, Number(other.dieFaces) || 6);
    const rangeOf = (c) => Number(c.range?.max ?? c.range) || 0;
    if (rangeOf(other) > rangeOf(main)) main.range = foundry.utils.deepClone(other.range);
    const inf = blast.infusion ?? { damageTypes: [], traits: { melee: [], ranged: [] }, range: null };
    const traits = inf.traits ?? { melee: [], ranged: [] };
    blast.infusion = {
        ...inf,
        traits: {
            melee: [...new Set([...(traits.melee ?? []), state.secondary])],
            ranged: [...new Set([...(traits.ranged ?? []), state.secondary])],
        },
    };
    return true;
}

async function twoElementBlast(blast, params) {
    const actor = blast.actor;
    const primary = params?.element;
    const configs = blast.configs ?? [];
    const others = configs.filter((c) => c.element !== primary && c.ready !== false);
    if (!others.length) {
        ui.notifications?.warn(t("TwoElement.NeedTwo", { name: actor.name }));
        return undefined;
    }
    const label = (element) => configs.find((c) => c.element === element)?.label ?? element;
    const typeLabel = (type) => game.i18n.localize(CONFIG.PF2E?.damageTypes?.[type] ?? type);
    const options = others.flatMap((c) => (c.damageTypes ?? []).map((d) => ({ element: c.element, type: d.value ?? d })));
    const content = `<p>${t("TwoElement.Intro", { element: esc(label(primary)), type: esc(typeLabel(params.damageType)) })}</p>
        <div class="form-group"><label>${t("TwoElement.Second")}</label><select name="second">${options
            .map((o, i) => `<option value="${o.element}|${o.type}" ${i === 0 ? "selected" : ""}>${esc(label(o.element))} — ${esc(typeLabel(o.type))}</option>`)
            .join("")}</select></div>
        <div class="form-group"><label>${t("TwoElement.Odd")}</label><select name="odd">
            <option value="primary">${esc(label(primary))}</option><option value="secondary">${t("TwoElement.SecondElement")}</option></select></div>`;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const result = await DialogV2?.wait({
        window: { title: t("TwoElement.Title"), icon: "fa-solid fa-yin-yang" },
        content,
        buttons: [
            { action: "ok", label: t("Infusion.Blast"), icon: "fa-solid fa-burst", default: true,
              callback: (_e, button) => ({ second: button.form?.elements?.second?.value, odd: button.form?.elements?.odd?.value }) },
            { action: "cancel", label: t("Infusion.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: true,
    }).catch(() => null);
    if (!result?.second) return null;
    const [secondary, secondaryType] = String(result.second).split("|");
    const state = { primary, primaryType: params.damageType, secondary, secondaryType, odd: result.odd === "secondary" ? "secondary" : "primary" };
    await actor.setFlag(MOD, "twoElementBlast", state);
    const fresh = freshBlast(actor, blast);
    applyTwoElement(fresh, state);
    return fresh.attack({ ...params });
}

/** Damage wrapper: the two-element blast's damage uses the best die and both elements' traits */
export function prepareTwoElementDamage(blast, params) {
    const state = blast?.actor?.getFlag?.(MOD, "twoElementBlast");
    if (!state || params?.element !== state.primary) return;
    applyTwoElement(blast, state);
}

/** How a two-element blast's damage divides: { a, b } for the two types */
export function twoElementSplit(total, odd = "primary") {
    const big = Math.ceil(total / 2);
    const small = Math.floor(total / 2);
    return odd === "secondary" ? { a: small, b: big } : { a: big, b: small };
}

/** User's client, as the blast's damage card is made: note how it divides */
export function onTwoElementDamagePreCreate(message) {
    const actor = message.actor;
    const state = actor?.getFlag?.(MOD, "twoElementBlast");
    if (!state) return;
    const roll = message.rolls?.[0];
    const main = (roll?.instances ?? []).find((i) => !i.persistent && String(i.type) === state.primaryType);
    const total = Number(main?.total) || 0;
    const { a, b } = twoElementSplit(total, state.odd);
    const typeLabel = (type) => game.i18n.localize(CONFIG.PF2E?.damageTypes?.[type] ?? type);
    message.updateSource({
        [`flags.${MOD}.twoElement`]: { ...state, a, b },
        flavor: `${message.flavor ?? ""}<div class="pnca-note"><strong>${esc(t("TwoElement.Title"))}:</strong> ${esc(t("TwoElement.Split", { a, typeA: typeLabel(state.primaryType), b, typeB: typeLabel(state.secondaryType) }))}</div>`,
    });
    Promise.resolve().then(() => actor.unsetFlag(MOD, "twoElementBlast")).catch(() => null);
}

/** GM: the roll to apply for a two-element blast — the main damage split into the two types */
export function twoElementRoll(roll, info) {
    try {
        const instances = roll?.instances ?? [];
        const index = instances.findIndex((i) => !i.persistent && String(i.type) === info.primaryType);
        if (index < 0) return roll;
        const Pool = roll.terms?.[0]?.constructor;
        const Instance = instances[0]?.constructor;
        const RollClass = roll.constructor;
        if (!Pool?.fromRolls || !Instance?.fromData || !RollClass?.fromTerms) return roll;
        const main = instances[index];
        const total = Number(main.total) || 0;
        const { a, b } = twoElementSplit(total, info.odd);
        const keep = (inst, amount) => {
            const clone = Instance.fromData(inst.toJSON());
            const over = (Number(clone.total) || 0) - amount;
            return over > 0 ? RollClass.fromTerms([Pool.fromRolls([clone])]).alter(1, -over).instances[0] : clone;
        };
        const partA = keep(main, a);
        const json = main.toJSON();
        json.options = { ...(json.options ?? {}), flavor: String(json.options?.flavor ?? info.primaryType).replace(info.primaryType, info.secondaryType) };
        const typedB = Instance.fromData(json);
        const partB = keep(typedB, b);
        const rest = instances.filter((_, i) => i !== index).map((i) => Instance.fromData(i.toJSON()));
        return RollClass.fromTerms([Pool.fromRolls([partA, partB, ...rest])]);
    } catch (err) {
        warn("Could not split the two-element damage; applying it as one type", err);
        return roll;
    }
}

/* ---------------- Chain Infusion ---------------- */

const chains = new Map(); // actor uuid → chain state while it runs

export const chainRunning = (actor) => chains.has(actor?.uuid);

async function chainBlast(blast, params) {
    const actor = blast.actor;
    const state = { hits: [], tried: [], melee: !!(params?.melee ?? true), params: { ...params } };
    chains.set(actor.uuid, state);
    try {
        let current = freshBlast(actor, blast);
        let attackParams = { ...params };
        let from = game.user.targets?.first?.()?.document ?? null;
        let last = null;
        for (let n = 1; n <= 5; n++) {
            if (!from) break;
            state.tried.push(from.uuid);
            const roll = await current.attack(attackParams);
            if (!roll) break;
            if (n === 1) last = roll;
            const degree = typeof roll.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll.options?.degreeOfSuccess;
            if (typeof degree !== "number" || degree < 2) break;
            state.hits.push({ token: from.uuid, outcome: DEGREES[degree] });
            if (n === 5) break;
            const next = await pickChainTarget(actor, current, from, state, attackParams);
            if (!next) break;
            // The next blast is ranged, made from the creature just hit: range is measured from there
            try {
                next.object?.setTarget?.(true, { releaseOthers: true });
            } catch {
                /* no canvas */
            }
            current = freshBlast(actor, blast);
            const cfg = (current.configs ?? []).find((c) => c.element === params.element);
            if (cfg?.range) cfg.range = { ...cfg.range, max: 10_000 };
            attackParams = { ...params, melee: false, mapIncreases: Math.min(2, (attackParams.mapIncreases ?? 0) + 1) };
            from = next;
        }
        if (state.hits.length) await rollChainDamage(actor, state);
        else if (state.tried.length > 1) await postNote(t("Chain.Ended", { name: esc(actor.name) }), { actor });
        return last;
    } finally {
        chains.delete(actor.uuid);
    }
}

function chainRange(blast, element) {
    const cfg = (blast.configs ?? []).find((c) => c.element === element);
    return Number(cfg?.range?.max ?? cfg?.range) || 30;
}

async function pickChainTarget(actor, blast, from, state, params) {
    const range = chainRange(new game.pf2e.ElementalBlast(actor), params.element);
    const kinToken = tokenOf(actor);
    const scene = from.parent ?? canvas?.scene;
    const candidates = (scene?.tokens ?? [])
        .filter((tok) => tok.actor && tok !== kinToken && !state.tried.includes(tok.uuid) && !tok.hidden)
        .map((tok) => ({ tok, feet: feetBetween(tokenCenter(tok), tokenCenter(from)) }))
        .filter((c) => c.feet <= range)
        .sort((x, y) => x.feet - y.feet);
    if (!candidates.length) {
        await postNote(t("Chain.NoneInRange", { name: esc(actor.name), from: esc(from.name), range }), { actor });
        return null;
    }
    const pick = await choose({
        title: t("Chain.Title", { n: state.tried.length + 1 }),
        content: t("Chain.Pick", { from: esc(from.name), range }),
        options: [
            ...candidates.map((c) => ({ label: `${c.tok.name} (${c.feet} ft)`, value: c.tok.uuid })),
            { label: t("Chain.Stop"), value: "" },
        ],
    });
    return pick ? candidates.find((c) => c.tok.uuid === pick)?.tok ?? null : null;
}

/** One damage roll for the whole chain; the GM applies it to every creature hit */
async function rollChainDamage(actor, state) {
    const first = state.hits[0];
    const firstToken = resolveTokens([first.token])[0];
    try {
        firstToken?.object?.setTarget?.(true, { releaseOthers: true });
    } catch {
        /* no canvas */
    }
    const strength = state.melee ? Number(actor.abilities?.str?.mod ?? actor.system?.abilities?.str?.mod) || 0 : 0;
    pendingTargets.list = state.hits.map((h) => h.token);
    pendingTargets.extra = { chain: { hits: state.hits, meleeStrength: strength } };
    try {
        await new game.pf2e.ElementalBlast(actor).damage({
            element: state.params.element,
            damageType: state.params.damageType,
            melee: state.melee,
            outcome: "success",
        });
    } catch (err) {
        warn("Could not roll the chain's damage", err);
    } finally {
        pendingTargets.list = null;
        pendingTargets.extra = null;
    }
}

/** GM: apply a chain's single damage roll to every creature it hit (doubled on a critical hit) */
export async function applyChainDamage(message) {
    const chain = message.flags?.[MOD]?.chain;
    if (!chain?.hits?.length) return false;
    const roll = message.rolls?.[0];
    if (!roll) return true;
    for (const [i, hit] of chain.hits.entries()) {
        const token = resolveTokens([hit.token])[0];
        if (!token) continue;
        let damage = roll;
        // Strength from a melee first blast only counts for that blast
        if (i > 0 && chain.meleeStrength > 0) damage = subtractFrom(damage, () => true, chain.meleeStrength);
        if (hit.outcome === "criticalSuccess") damage = splitAlter(damage, 2, 2) ?? damage;
        await applyRoll(damage, token, { message, outcome: hit.outcome });
    }
    return true;
}

/* ============================================================== */
/*  Sustained impulses                                             */
/* ============================================================== */

/** Can this impulse be Sustained, and for how long at most (rounds, or null for no limit)? */
export function sustainInfo(item) {
    const text = String(item?.system?.description?.value ?? "").replace(/<[^>]+>/g, " ");
    if (!/\bcan\s+Sustain\b|\bSustain (?:the|this) (?:impulse|effect|form)\b/i.test(text)) return null;
    const m = text.match(/Sustain[^.]{0,40}?up to (\d+) (minute|round)s?/i);
    const maxRounds = m ? Number(m[1]) * (/minute/i.test(m[2]) ? 10 : 1) : null;
    return { maxRounds };
}

/** User's client: a sustainable impulse was used */
export async function trackSustained(card, item) {
    if (!setting("kinSustain")) return;
    const info = sustainInfo(item);
    const actor = card.actor ?? item.actor;
    if (!info || !actor?.isOwner) return;
    const entry = { item: item.uuid, name: item.name, img: item.img ?? null, card: card.id, combat: game.combat?.started ? game.combat.id : null, started: combatRound(), turnsLeft: 2, maxRounds: info.maxRounds };
    await actor.setFlag(MOD, `sustained.${card.id}`, entry);
}

export function sustainedOf(actor) {
    return Object.entries(actor?.getFlag?.(MOD, "sustained") ?? {})
        .filter(([, e]) => e && typeof e === "object")
        .map(([id, e]) => ({ id, ...e }));
}

function maxedOut(entry) {
    const round = combatRound();
    return !!entry.maxRounds && round !== null && entry.started !== null && round - entry.started >= entry.maxRounds;
}

/** Sustain (or Dismiss) one of an actor's impulses; runs on the owner's client */
export async function sustainImpulse(actor, id, { free = false } = {}) {
    const entry = sustainedOf(actor).find((e) => e.id === id);
    if (!entry) return false;
    if (maxedOut(entry)) {
        ui.notifications?.warn(t("Sustain.Maxed", { impulse: entry.name }));
        return false;
    }
    await actor.setFlag(MOD, `sustained.${id}.turnsLeft`, 2);
    await asGM({ action: "sustainAreas", card: entry.card });
    await postNote(t(free ? "Sustain.SustainedFree" : "Sustain.Sustained", { name: esc(actor.name), impulse: esc(entry.name) }), { actor });
    return true;
}

export async function dismissImpulse(actor, id) {
    const entry = sustainedOf(actor).find((e) => e.id === id);
    if (!entry) return false;
    await actor.unsetFlag(MOD, `sustained.${id}`);
    await asGM({ action: "dismissImpulse", card: entry.card, item: entry.item });
    await postNote(t("Sustain.Dismissed", { name: esc(actor.name), impulse: esc(entry.name) }), { actor });
    return true;
}

onGM("sustainAreas", async ({ card }) => {
    for (const scene of game.scenes?.contents ?? [canvas?.scene].filter(Boolean)) {
        for (const region of scene.regions ?? []) {
            if (region.flags?.pf2e?.messageId !== card) continue;
            const placed = region.flags?.[ENGINE]?.placed;
            if (placed?.mode === "timed") await region.update({ [`flags.${ENGINE}.placed.turnsLeft`]: 2 }).catch(() => null);
        }
    }
});

onGM("dismissImpulse", async ({ card, item }) => {
    for (const scene of game.scenes?.contents ?? [canvas?.scene].filter(Boolean)) {
        for (const region of [...(scene.regions ?? [])]) {
            if (region.flags?.pf2e?.messageId === card) await region.delete().catch(() => null);
        }
        for (const tok of scene.tokens ?? []) {
            const effects = (tok.actor?.itemTypes?.effect ?? []).filter((e) => e.system?.context?.origin?.item === item && e.system?.duration?.unit !== "unlimited");
            if (effects.length) await tok.actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => null);
        }
    }
});

/** GM: end of the kineticist's turn — impulses not Sustained run out */
export async function onEndTurnSustained(actor) {
    const entries = sustainedOf(actor);
    if (!entries.length) return;
    for (const entry of entries) {
        const left = (Number(entry.turnsLeft) || 1) - 1;
        if (left <= 0 || maxedOut(entry)) {
            await actor.unsetFlag(MOD, `sustained.${entry.id}`).catch(() => null);
            await postNote(t("Sustain.Ended", { name: esc(actor.name), impulse: esc(entry.name) }), { actor });
        } else {
            await actor.setFlag(MOD, `sustained.${entry.id}.turnsLeft`, left).catch(() => null);
        }
    }
}

/* ============================================================== */
/*  Start of turn                                                  */
/* ============================================================== */

/** The stance impulses an actor knows that use the kinetic aura (for Imperious Aura) */
function auraStances(actor) {
    return (actor?.itemTypes?.feat ?? []).filter((f) => {
        const traits = traitsOf(f);
        return traits.includes("impulse") && traits.includes("stance") && /kinetic aura/i.test(f.system?.description?.value ?? "");
    });
}

/** Impulses from an earlier encounter (or used outside one) aren't still running */
async function pruneSustained(actor) {
    const current = game.combat?.started ? game.combat.id : null;
    for (const entry of sustainedOf(actor)) {
        if (entry.combat !== current) await actor.unsetFlag(MOD, `sustained.${entry.id}`).catch(() => null);
    }
}

/** GM: what the kineticist can do as their turn begins; asks their player (or the GM) */
export async function onStartTurnPrompt(actor) {
    if (!actor?.isOfType?.("character")) return;
    await pruneSustained(actor);
    const sustained = setting("kinSustain") ? sustainedOf(actor) : [];
    const effortless = !!featOf(actor, "effortless-impulse") && sustained.length > 0;
    const imperious = setting("kinImperiousAura") && !!featOf(actor, "imperious-aura") && auraActive(actor) ? auraStances(actor) : [];
    const magnetic = setting("kinMagneticField") ? effectOf(actor, "stance-magnetic-field") : null;
    if (!sustained.length && !imperious.length && !magnetic) return;
    const data = {
        kind: "kinTurnStart",
        actor: actor.uuid,
        sustained: sustained.map((e) => ({ id: e.id, name: e.name, turnsLeft: e.turnsLeft, maxed: maxedOut(e) })),
        effortless,
        stances: imperious.map((f) => ({ uuid: f.uuid, name: f.name })),
        polarity: magnetic ? actor.getFlag(MOD, "magneticPolarity") ?? "attract" : null,
    };
    askOwner(actor, data, 300_000).catch((err) => warn("Start of turn", err));
}

onAsk("kinTurnStart", async (data) => {
    const actor = await fromUuid(data.actor);
    if (!actor) return null;
    const rows = [];
    if (data.sustained?.length) {
        rows.push(`<h4>${t("TurnStart.Sustained")}</h4>`);
        for (const e of data.sustained) {
            const status = e.maxed ? t("TurnStart.Maxed") : e.turnsLeft <= 1 ? t("TurnStart.EndsThisTurn") : "";
            rows.push(`<div class="form-group"><label>${esc(e.name)} <small>${esc(status)}</small></label><select name="sus-${e.id}">
                <option value="">${t("TurnStart.Leave")}</option>${e.maxed ? "" : `<option value="sustain">${t("TurnStart.Sustain")}</option>`}
                <option value="dismiss">${t("TurnStart.Dismiss")}</option></select></div>`);
        }
        if (data.effortless) {
            const opts = data.sustained.filter((e) => !e.maxed).map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join("");
            rows.push(`<div class="form-group"><label>${t("TurnStart.Effortless")}</label><select name="effortless"><option value="">${t("TurnStart.None")}</option>${opts}</select></div>`);
        }
    }
    if (data.stances?.length) {
        const opts = data.stances.map((s) => `<option value="${esc(s.uuid)}">${esc(s.name)}</option>`).join("");
        rows.push(`<h4>${t("TurnStart.Imperious")}</h4><div class="form-group"><label>${t("TurnStart.ImperiousPick")}</label><select name="imperious"><option value="">${t("TurnStart.None")}</option>${opts}</select></div>`);
    }
    if (data.polarity) {
        rows.push(`<h4>${t("TurnStart.Magnetic")}</h4><div class="pnca-infusion">${["attract", "repel"]
            .map((p) => `<label><input type="radio" name="polarity" value="${p}" ${p === data.polarity ? "checked" : ""}> ${t(`Magnetic.${p}`)}</label>`)
            .join("")}</div>`);
    }
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const form = await DialogV2?.wait({
        window: { title: t("TurnStart.Title", { name: actor.name }), icon: "fa-solid fa-hourglass-start" },
        content: `<div class="pnca-turn-start">${rows.join("")}</div>`,
        buttons: [
            {
                action: "ok", label: t("TurnStart.Done"), icon: "fa-solid fa-check", default: true,
                callback: (_e, button) => {
                    const els = button.form?.elements;
                    const out = { sustain: {}, effortless: els?.effortless?.value ?? "", imperious: els?.imperious?.value ?? "", polarity: els?.polarity?.value ?? data.polarity };
                    for (const e of data.sustained ?? []) out.sustain[e.id] = els?.[`sus-${e.id}`]?.value ?? "";
                    return out;
                },
            },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!form) return null;
    await applyTurnStart(actor, data, form);
    return true;
});

export async function applyTurnStart(actor, data, form) {
    for (const e of data.sustained ?? []) {
        const free = form.effortless === e.id;
        const choice = form.sustain?.[e.id];
        if (choice === "dismiss") await dismissImpulse(actor, e.id);
        else if (choice === "sustain" || free) await sustainImpulse(actor, e.id, { free });
    }
    if (form.imperious) {
        await postNote(t("TurnStart.ImperiousUsed", { name: esc(actor.name), stance: esc(data.stances.find((s) => s.uuid === form.imperious)?.name ?? "") }), { actor });
        await game.pf2e?.rollItemMacro?.(form.imperious);
    }
    if (data.polarity && form.polarity && form.polarity !== data.polarity) await setPolarity(actor, form.polarity);
}

/* ============================================================== */
/*  Magnetic Field                                                 */
/* ============================================================== */

export async function setPolarity(actor, polarity) {
    await actor.setFlag(MOD, "magneticPolarity", polarity);
    const effect = effectOf(actor, "stance-magnetic-field");
    const base = game.i18n.localize("Stance: Magnetic Field").replace(/\s*\(.*\)$/, "");
    if (effect) await effect.update({ name: `${String(effect.name).replace(/\s*\(.*\)$/, "") || base} (${t(`Magnetic.${polarity}`)})` }).catch(() => null);
    await postNote(t("Magnetic.Set", { name: esc(actor.name), polarity: t(`Magnetic.${polarity}`) }), { actor });
}

/** User's client: Magnetic Field was used — choose the polarity */
export async function onMagneticFieldUsed(card, item) {
    if (!setting("kinMagneticField")) return;
    const actor = card.actor ?? item.actor;
    const polarity = await choose({
        title: item.name,
        content: t("Magnetic.Pick"),
        options: [{ label: t("Magnetic.attract"), value: "attract" }, { label: t("Magnetic.repel"), value: "repel" }],
    });
    if (!polarity) return;
    // the stance's effect goes on alongside this card; give it a moment
    for (let i = 0; i < 10 && !effectOf(actor, "stance-magnetic-field"); i++) await new Promise((r) => setTimeout(r, 200));
    await setPolarity(actor, polarity);
}

/** GM: a metal creature moving the hard way through a Magnetic Field (difficult terrain) */
export async function magneticMove(doc, fromCenter, toCenter, isMetal) {
    if (!setting("kinMagneticField") || !doc?.actor || !isMetal(doc.actor)) return;
    for (const k of kineticistsOnScene()) {
        if (k.actor === doc.actor || !effectOf(k.actor, "stance-magnetic-field")) continue;
        const kc = tokenCenter(k.token);
        const before = feetBetween(fromCenter, kc);
        const after = feetBetween(toCenter, kc);
        if (Math.min(before, after) > k.radius) continue;
        const polarity = k.actor.getFlag(MOD, "magneticPolarity") ?? "attract";
        const hard = polarity === "attract" ? after > before : after < before;
        if (!hard) continue;
        await postNote(t(`Magnetic.Difficult.${polarity}`, { mover: esc(doc.name), name: esc(k.actor.name) }), { actor: doc.actor });
    }
}

/* ============================================================== */
/*  Desert Wind and Air Shroud (attack rolls), Desert Wind damage   */
/* ============================================================== */

function degreeFor(total, dc, die) {
    let degree = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) degree = Math.min(3, degree + 1);
    else if (die === 1) degree = Math.max(0, degree - 1);
    return degree;
}

/** Does the straight line from a to b pass within `r` pixels of point c? */
function segmentNear(a, b, c, r) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const tt = len2 ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2)) : 0;
    const px = a.x + tt * dx - c.x;
    const py = a.y + tt * dy - c.y;
    return px * px + py * py <= r * r;
}

function tokenFromCheck(message) {
    if (message.token) return message.token;
    const id = ctxOf(message)?.token ?? message.speaker?.token;
    const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
    return (id && scene?.tokens?.get?.(id)) || tokenOf(message.actor);
}

/** User's client, as an attack roll's card is made: Desert Wind concealment, and Air Shroud's −1 to ranged weapons */
export function onAttackPreCreate(message) {
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll" || ctx.isReroll) return;
    const roll = message.rolls?.[0];
    const dc = ctx.dc?.value;
    if (!roll || typeof dc !== "number" || typeof roll.total !== "number") return;
    const attacker = tokenFromCheck(message);
    let target = null;
    try {
        target = ctx.target?.token ? fromUuidSync(ctx.target.token) : null;
    } catch {
        target = null;
    }
    if (!attacker || !target) return;
    const kins = kineticistsOnScene();
    if (!kins.length) return;
    const notes = [];
    let total = roll.total;
    let degree = DEGREES.indexOf(ctx.outcome);
    const die = (roll.dice ?? []).find((d) => d.faces === 20)?.total ?? null;

    // Air Shroud: a ranged weapon attack whose path passes through the aura
    const opts = new Set(ctx.options ?? []);
    const ranged = opts.has("item:ranged") || opts.has("ranged") || (ctx.domains ?? []).includes("ranged-attack-roll") || !!message.item?.isRanged;
    const weapon = ["weapon", "melee"].includes(message.item?.type) || (ctx.domains ?? []).some((d) => /strike-attack-roll$/.test(d));
    if (setting("kinAirShroud") && ranged && weapon) {
        const size = gridSize(attacker.parent);
        const through = kins.some((k) => {
            if (!effectOf(k.actor, "stance-air-shroud")) return false;
            const r = (k.radius / gridDistance(attacker.parent)) * size + ((k.token.width ?? 1) * size) / 2;
            return segmentNear(tokenCenter(attacker), tokenCenter(target), tokenCenter(k.token), r);
        });
        if (through) {
            total -= 1;
            const after = degreeFor(total, dc, die);
            notes.push(t(after !== degree ? "AirShroud.Changed" : "AirShroud.Note", { result: game.i18n.localize(`PF2E.Check.Result.Degree.Attack.${DEGREES[after]}`) }));
            degree = after;
        }
    }

    // Desert Wind: concealed across the aura's edge — DC 5 flat check
    const alreadyConcealed = ["target:condition:concealed", "target:condition:hidden", "target:condition:undetected"].some((o) => opts.has(o));
    if (setting("kinDesertWind") && !alreadyConcealed && degree >= 2) {
        const concealed = kins.some((k) => {
            if (!effectOf(k.actor, "stance-desert-wind")) return false;
            const attackerIn = inAura(k.token, attacker, k.radius);
            const targetIn = inAura(k.token, target, k.radius);
            if (attackerIn === targetIn) return false;
            return targetIn || attacker.actor !== k.actor;
        });
        if (concealed) {
            let flat = null;
            try {
                flat = new Roll("1d20").evaluateSync({ strict: false }).total;
            } catch {
                flat = Math.ceil(Math.random() * 20);
            }
            if (flat < 5) {
                degree = 1;
                notes.push(t("DesertWind.Missed", { roll: flat }));
            } else {
                notes.push(t("DesertWind.Passed", { roll: flat }));
            }
        }
    }

    if (!notes.length) return;
    const rolls = message.rolls.map((r, i) => {
        const json = r.toJSON();
        if (i === 0) {
            json.options = { ...(json.options ?? {}), degreeOfSuccess: degree };
            if (total !== roll.total) json.total = total;
        }
        return json;
    });
    message.updateSource({
        rolls,
        "flags.pf2e.context.outcome": DEGREES[degree],
        flavor: `${message.flavor ?? ""}${notes.map((n) => `<div class="pnca-note">${n}</div>`).join("")}`,
    });
}

/** Before an impulse's damage is rolled: set Desert Wind's extra slashing damage (single or several targets) */
export async function prepareDesertWind(actor, item, tokens) {
    if (!setting("kinDesertWind")) return;
    const effect = effectOf(actor, "stance-desert-wind");
    if (!effect || typeof actor.toggleRollOption !== "function") return;
    const kinToken = tokenOf(actor);
    const air = traitsOf(item).includes("air") || item === "air";
    const list = (tokens ?? []).filter(Boolean);
    const inside = list.some((tok) => inAura(kinToken, tok, radiusOf(actor)));
    const want = air && inside ? (list.length === 1 ? "single" : "multiple") : null;
    try {
        await actor.toggleRollOption("all", "desert-wind-damage", effect.id, !!want, want);
    } catch (err) {
        warn("Desert Wind", err);
    }
}

/* ============================================================== */
/*  Drowning Mist                                                  */
/* ============================================================== */

export async function onDrowningMistUsed(card, item) {
    if (!setting("kinDrowningMist")) return;
    const actor = card.actor ?? item.actor;
    if (!actor || effectOf(actor, "stance-drowning-mist")) return;
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: `Stance: ${item.name}`,
            img: item.img,
            system: {
                slug: "stance-drowning-mist",
                description: { value: `<p>${t("Drowning.Effect")}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: true },
                traits: { value: ["stance"] },
                rules: [],
                context: effectContext(actor, tokenOf(actor), item, actor, tokenOf(actor)),
            },
            flags: { [MOD]: { drowningMist: true } },
        },
    ]);
    const token = card.token ?? tokenOf(actor);
    if (token) await asGM({ action: "drowningRegion", token: token.uuid, radius: Number(actor.flags?.system?.kineticist?.auraRadius) || 10, name: item.name });
}

/** GM: the aura is difficult terrain while in Drowning Mist (a region that moves with the kineticist) */
onGM("drowningRegion", async ({ token, radius, name }) => {
    const doc = await fromUuid(token);
    const scene = doc?.parent;
    if (!scene) return false;
    if ((scene.regions ?? []).some((r) => r.flags?.[MOD]?.drowningRegion === doc.actor?.uuid)) return true;
    const size = scene.grid?.size ?? 100;
    const px = (radius / (scene.grid?.distance ?? 5)) * size;
    // Walking, crawling, climbing and burrowing cost double; swimming and flying don't
    const actions = Object.keys(CONFIG.Token?.movement?.actions ?? { walk: 1, crawl: 1, climb: 1, burrow: 1 }).filter((a) => !["fly", "swim", "blink", "displace"].includes(a));
    await scene.createEmbeddedDocuments("Region", [
        {
            name: t("Drowning.Region", { name }),
            shapes: [{ type: "emanation", radius: px, x: doc.x, y: doc.y, base: { type: "token", x: doc.x, y: doc.y, width: doc.width ?? 1, height: doc.height ?? 1, shape: doc._source?.shape ?? doc.shape ?? 0 } }],
            color: "#3a7ca5",
            highlightMode: "coverage",
            visibility: globalThis.CONST?.REGION_VISIBILITY?.LAYER ?? 0,
            attachment: { token: doc.id },
            behaviors: [{ type: "modifyMovementCost", name: t("Drowning.Region", { name }), system: { difficulties: Object.fromEntries(actions.map((a) => [a, 2])) } }],
            flags: { "pf2e-toolbelt": { targetHelper: { skip: true } }, [MOD]: { drowningRegion: doc.actor?.uuid ?? null } },
        },
    ]);
    return true;
});

/** The stance ended: its difficult terrain goes */
export async function onDrowningMistEnded(item) {
    if (!isActiveGM() || item?.system?.slug !== "stance-drowning-mist") return;
    const actor = item.actor;
    for (const scene of game.scenes ?? []) {
        const ids = (scene.regions ?? []).filter((r) => r.flags?.[MOD]?.drowningRegion === actor?.uuid).map((r) => r.id);
        if (ids.length) await scene.deleteEmbeddedDocuments("Region", ids).catch(() => {});
    }
}

function breathesAir(actor) {
    const traits = new Set(actor?.system?.traits?.value ?? []);
    if (["construct", "undead", "aquatic", "amphibious"].some((tr) => traits.has(tr))) return false;
    const swim = actor?.system?.movement?.speeds?.swim ?? actor?.system?.attributes?.speed?.otherSpeeds?.find?.((s) => s.type === "swim");
    return !(swim && (Number(swim.value ?? swim.total ?? swim) || 0) > 0);
}

/** GM: end of a creature's turn in a Drowning Mist — it ran out of breath this round, so it saves */
export async function onEndTurnDrowning(combatant) {
    if (!setting("kinDrowningMist")) return;
    const token = combatant?.token ?? tokenOf(combatant?.actor);
    const actor = token?.actor;
    if (!actor || !breathesAir(actor)) return;
    for (const k of kineticistsOnScene()) {
        if (k.actor === actor || !effectOf(k.actor, "stance-drowning-mist")) continue;
        if (!inAura(k.token, token, k.radius)) continue;
        if ((actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.drowningImmune === k.actor.uuid)) continue;
        const key = `drowning.${token.id}`;
        const round = roundKey();
        if (round && k.actor.getFlag(MOD, key) === round) continue;
        if (round) await k.actor.setFlag(MOD, key, round);
        const feat = featOf(k.actor, "drowning-mist");
        const dc = impulseDC(k.actor, "class");
        const save = { saveType: "fortitude", dc, item: feat, origin: k.actor };
        const resolve = (degree) => drowningResult(token, k, typeof degree === "number" ? degree : null).catch((err) => warn(err));
        if (isPlayerCreature(actor)) promptSave(token, save).then(resolve);
        else {
            const roll = await rollSaveFor(token, save);
            await resolve(typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : null);
        }
    }
}

async function drowningResult(token, k, degree) {
    if (degree === null) return;
    const actor = token.actor;
    if (degree === 3) {
        await actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Drowning.Immune", { name: k.actor.name }),
                img: "icons/magic/water/bubbles-air-water-blue.webp",
                system: {
                    slug: `${MOD}-drowning-immune`,
                    description: { value: `<p>${t("Drowning.ImmuneText")}</p>` },
                    duration: { value: 24, unit: "hours", expiry: "turn-start", sustained: false },
                    tokenIcon: { show: false },
                    rules: [],
                },
                flags: { [MOD]: { drowningImmune: k.actor.uuid } },
            },
        ]);
    } else if (degree <= 1) {
        await setConditionAtLeast(actor, "sickened", degree === 0 ? 2 : 1);
        await postNote(t("Drowning.Sickened", { target: esc(token.name), value: degree === 0 ? 2 : 1 }), { actor: k.actor });
    }
}

/* ============================================================== */
/*  The kinetic aura on the map                                    */
/* ============================================================== */

/** Would the system draw this token's auras right now? (same rules as the system's aura renderer) */
function systemShowsAura(token) {
    const scene = canvas?.scene;
    const encounter = !!token?.combatant?.encounter?.active;
    return !!scene && scene.canHaveAuras !== false && !!scene.tokenVision && scene.isInFocus !== false &&
        (game.user.isGM || token.actor?.alliance === "party") &&
        (token.controlled || token.hover || token.layer?.highlightObjects || encounter);
}

export function auraElement(actor) {
    for (const el of ["fire", "air", "water", "earth", "wood", "metal"]) {
        if ((actor?.itemTypes?.feat ?? []).some((f) => slugOf(f) === `${el}-gate` || f.system?.slug === `${el}-gate`)) return el;
        if (actor?.rollOptions?.all?.[`self:kinetic-gate:${el}`] || actor?.rollOptions?.all?.[`feature:${el}-gate`]) return el;
    }
    return null;
}

/** refreshToken: draw (or hide) the aura ring the system wouldn't show */
export function drawAuraRing(token) {
    // Accept a token document too
    if (token && typeof token.addChild !== "function") token = token.object ?? null;
    if (!token || typeof token.addChild !== "function") return;
    try {
        const actor = token?.actor;
        let ring = token?.pncaAuraRing;
        const show = setting("kinAuraRing") && actor?.isOfType?.("character") && auraActive(actor) && !token.document?.hidden &&
            (game.user.isGM || actor.alliance === "party" || actor.isOwner) && !systemShowsAura(token);
        if (!show) {
            if (ring) ring.visible = false;
            return;
        }
        if (!ring || ring.destroyed) {
            ring = new PIXI.Graphics();
            ring.eventMode = "none";
            token.pncaAuraRing = ring;
            token.addChildAt?.(ring, 0) ?? token.addChild(ring);
        }
        const size = canvas.grid.size;
        const radius = (radiusOf(actor) / canvas.dimensions.distance) * size + ((token.document.width ?? 1) * size) / 2;
        const color = ELEMENT_COLORS[auraElement(actor)] ?? 0x7fd3c8;
        const key = `${radius}|${color}`;
        if (ring.pncaKey !== key) {
            ring.clear();
            ring.lineStyle(3, color, 0.7).beginFill(color, 0.06).drawCircle(0, 0, radius).endFill();
            ring.pncaKey = key;
        }
        ring.position.set(token.w / 2, token.h / 2);
        ring.visible = true;
    } catch (err) {
        warn("Aura ring", err);
    }
}

/* ============================================================== */
/*  Overflow warning                                               */
/* ============================================================== */

/** The aura stances an actor is in (they end when an overflow impulse ends the aura) */
export function activeAuraStances(actor) {
    const names = new Set(auraStances(actor).map((f) => `stance: ${f.name}`.toLowerCase()));
    const slugs = new Set(auraStances(actor).map((f) => `stance-${slugOf(f)}`));
    return (actor?.itemTypes?.effect ?? []).filter((e) => !e.isExpired && (slugs.has(slugOf(e)) || names.has(String(e.name).replace(/\s*\(.*\)$/, "").toLowerCase())));
}

/** Would using this impulse end the kinetic aura and with it a stance? */
export function overflowEndsStance(item) {
    const actor = item?.actor;
    if (!setting("kinOverflowWarning") || setting("kinOverflow") === "off") return [];
    if (!isImpulse(item) || !traitsOf(item).includes("overflow") || !auraActive(actor)) return [];
    return activeAuraStances(actor);
}

/** Item#toMessage wrapper: confirm before an overflow impulse ends an aura stance */
export async function confirmOverflow(item) {
    const stances = overflowEndsStance(item);
    if (!stances.length) return true;
    return confirmDialog({
        title: item.name,
        content: t("Overflow.Confirm", { impulse: esc(item.name), stances: stances.map((s) => esc(s.name)).join(", ") }),
    });
}

/** Character sheet: mark the Use button of an overflow impulse that would end a stance */
export function markOverflowButtons(sheet, html) {
    const root = html instanceof HTMLElement ? html : html?.[0] ?? sheet?.element;
    const actor = sheet?.actor;
    if (!root?.querySelectorAll || !actor) return;
    for (const row of root.querySelectorAll("li.action.item[data-item-id], li.item[data-item-id]")) {
        const item = actor.items.get(row.dataset.itemId);
        const stances = overflowEndsStance(item);
        if (!stances.length) continue;
        for (const button of row.querySelectorAll("button.use-action")) {
            button.classList.add("pnca-overflow-warning");
            button.dataset.tooltip = t("Overflow.Tooltip", { stances: stances.map((s) => s.name).join(", ") });
        }
    }
}

/* ============================================================== */
/*  Assume Earth's Mantle with Armor in Earth                      */
/* ============================================================== */

export async function onMantleUsed(card, item, useArmorImpulse) {
    const actor = card.actor ?? item.actor;
    const armor = featOf(actor, "armor-in-earth");
    if (!armor || !setting("kinArmor")) return;
    const add = await confirmDialog({ title: item.name, content: t("Mantle.AddArmor", { armor: esc(armor.name) }) });
    if (add) await useArmorImpulse(card, armor, { linkedStance: "assume-earths-mantle" });
}

/** deleteItem: the Mantle ended, so the Armor in Earth that came with it goes too */
export async function onMantleEnded(item, userId) {
    if (userId !== game.user.id) return;
    const actor = item?.actor;
    const isMantle = slugOf(item) === "stance-assume-earths-mantle" || /^Stance: Assume Earth's Mantle/i.test(item?.name ?? "");
    if (!isMantle || !actor) return;
    const linked = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.armorImpulse?.linkedStance === "assume-earths-mantle");
    for (const e of linked) await e.delete().catch(() => null);
}
