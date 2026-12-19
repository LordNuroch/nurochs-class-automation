/**
 * Kineticist, part 2: everything that isn't "a save or an attack against a creature".
 * Armor impulses, effects linked in impulse text, variants, rolling impulse damage, movement (pushes, auras,
 * areas, hazardous terrain), reactions (Deflecting Wave, Consume Power, Calcifying Sand, Volcanic Escape),
 * damage triggers (Shattershields, Spike Skin, Sea Glass Guardians), Lightning Rod, Turn the Wheel of Seasons.
 */

import {
    MOD, setting, t, warn, log, isActiveGM, ctxOf, esc, moduleActive, resolveTokens, tokenOfCheckMessage,
    isDone, markDone, postNote, applyRoll, rollAndApply, damageRollClass, rawDescription, paragraphsOf, labelToDegree,
    maskTags, effectContext, setConditionAtLeast, conditionUuid, addEffectFromUuid, tokenOf, roundKey, isEnemyOf,
    choose, askOwner, onAsk, onGM, asGM, confirmDialog, responderFor, gridSize, gridDistance, tokenCenter, feetBetween,
    pushDestination, moveToken, pickPoint, rollInlineDamage, subtractFrom, distanceBetween, applyLinksAndConditions,
    isPlayerCreature, promptSave, afterDamageHandlers } from "./core.js";
import * as More from "./kin-more.js";
import {
    analyzeImpulse, isImpulse, isUseCard, groupOf, slugOf, traitsOf, auraEffects, auraActive, impulseDC, rollSaveFor,
    processImpulseTarget, kineticistsOnScene, stanceEffect, driftingPollen, ELEMENTS, placesAreaFirst, deferAreaDamage,
} from "./kineticist.js";

const SHIELD_MOD = "pf2e-shield-block-prompt";
const PHYSICAL = ["bludgeoning", "piercing", "slashing", "bleed"];
const EFFECT_IDS = {
    spikeSkin: "pFEk5cwegWqXvX4D",
    ghosts: "mmaJYXBUxVncsOsx",
    ghostsMove: "Sb3ZdFs61atILypS",
    kindle: "bWvOkRT3alzllsiG",
    seaGlass: "LOql7Rc5anCse9Nx",
    shattershields: "6hh788S8hznyD66m",
    consumePower: "m5kXngVAHiprZea1",
};
const featEffect = (id) => `Compendium.pf2e.feat-effects.Item.${id}`;

function hasEffect(actor, id, name) {
    return (actor?.itemTypes?.effect ?? []).find((e) => (e.sourceId ?? "").endsWith(id) || e.name === name) ?? null;
}

function featOf(actor, slug) {
    return (actor?.itemTypes?.feat ?? []).find((f) => slugOf(f) === slug) ?? null;
}

function isMetalCreature(actor) {
    if (!actor) return false;
    const traits = actor.system?.traits?.value ?? actor.traits ?? [];
    if ((Array.isArray(traits) ? traits : [...traits]).includes("metal")) return true;
    const armor = (actor.itemTypes?.armor ?? []).find((a) => a.isEquipped ?? a.system?.equipped?.inSlot);
    return !!armor && ["chain", "composite", "plate"].includes(armor.system?.group ?? armor.group);
}

/* -------------------------------------------- */
/*  Armor impulses                              */
/* -------------------------------------------- */

const ARMOR_IMPULSES = {
    "armor-in-earth": (lvl) => ({
        acBonus: lvl >= 3 ? 5 : 4, dexCap: 1, checkPenalty: -2, speedPenalty: -10, strength: 3, bulk: 1, group: "plate",
        category: lvl >= 3 ? "heavy" : "medium", traits: lvl >= 3 ? ["bulwark"] : [], img: "icons/equipment/chest/breastplate-banded-steel-grey.webp",
    }),
    "hardwood-armor": () => ({
        acBonus: 3, dexCap: 2, checkPenalty: -2, speedPenalty: -5, strength: 2, bulk: 1, group: "wood", category: "medium", traits: [],
        img: "icons/equipment/chest/breastplate-collared-leather-brown.webp",
        shield: { uuid: "Compendium.pf2e.equipment-srd.Item.ezVp13Uw8cWW08Da", name: "Hardwood Shield" },
    }),
    "metal-carapace": () => ({
        acBonus: 3, dexCap: 2, checkPenalty: -2, speedPenalty: -5, strength: 2, bulk: 2, group: "plate", category: "medium", traits: ["noisy"],
        img: "icons/equipment/chest/breastplate-scale-grey.webp",
        shield: { uuid: "Compendium.pf2e.equipment-srd.Item.Yr9yCuJiAlFh3QEB", name: "Rusty Steel Shield" }, shatterOnCrit: true,
    }),
};

function highestArmorCategory(actor, preferred) {
    const defenses = actor.system?.proficiencies?.defenses ?? {};
    const rank = (k) => defenses[k]?.rank ?? defenses[k]?.value ?? 0;
    const order = [preferred, "heavy", "medium", "light", "unarmored"].filter((k, i, a) => a.indexOf(k) === i);
    let best = preferred;
    for (const k of order) if (rank(k) > rank(best)) best = k;
    return best;
}

async function endArmorImpulse(actor, effect) {
    const data = effect?.flags?.[MOD]?.armorImpulse;
    if (!data || !actor) return;
    const ids = [data.armorId, data.shieldId].filter((id) => id && actor.items.has(id));
    if (ids.length) await actor.deleteEmbeddedDocuments("Item", ids, { [MOD]: { internal: true } });
    const old = data.oldArmorId ? actor.items.get(data.oldArmorId) : null;
    if (old) await old.update({ "system.equipped.carryType": "worn", "system.equipped.inSlot": true });
}

/** User's client: the impulse was used. Swap in the impulse armor, optionally a shield */
async function useArmorImpulse(card, item, { linkedStance = null } = {}) {
    const slug = slugOf(item);
    const make = ARMOR_IMPULSES[slug];
    const actor = card.actor ?? item.actor;
    if (!make || !actor || !setting("kinArmor")) return;
    const lvl = actor.level ?? 1;
    const stats = make(lvl);

    // Using it again ends the existing one
    for (const old of (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.armorImpulse)) {
        await endArmorImpulse(actor, old);
        await actor.deleteEmbeddedDocuments("Item", [old.id], { [MOD]: { reverted: true } });
    }

    const worn = (actor.itemTypes?.armor ?? []).find((a) => a.system?.equipped?.inSlot && a.system?.equipped?.carryType === "worn");
    const runes = worn?.system?.runes ? foundry.utils.deepClone(worn.system.runes) : { potency: 0, resilient: 0, property: [] };
    const [armor] = await actor.createEmbeddedDocuments("Item", [
        {
            type: "armor",
            name: item.name,
            img: stats.img,
            system: {
                acBonus: stats.acBonus, dexCap: stats.dexCap, checkPenalty: stats.checkPenalty, speedPenalty: stats.speedPenalty,
                strength: stats.strength, bulk: { value: stats.bulk }, group: stats.group,
                category: highestArmorCategory(actor, stats.category),
                traits: { value: stats.traits, rarity: "common" },
                runes,
                equipped: { carryType: "worn", inSlot: true, invested: worn?.system?.equipped?.invested ?? null },
                description: { value: `<p>${esc(t("Armor.Description", { name: item.name }))}</p>` },
                level: { value: 0 },
                price: { value: {} },
            },
            flags: { [MOD]: { impulseArmor: true } },
        },
    ]);
    if (worn) await worn.update({ "system.equipped.inSlot": false });

    let shieldId = null;
    if (stats.shield && (actor.handsFree ?? 1) > 0) {
        const want = await confirmDialog({ title: item.name, content: t("Armor.ShieldPrompt", { shield: stats.shield.name }) });
        if (want) {
            const source = (await fromUuid(stats.shield.uuid))?.toObject?.();
            if (source) {
                const steps = Math.max(0, Math.floor((lvl - 1) / 3));
                source.name = stats.shield.name;
                source.system.hardness = (source.system.hardness ?? 0) + steps;
                source.system.hp = { ...(source.system.hp ?? {}), max: (source.system.hp?.max ?? 0) + 4 * steps, value: (source.system.hp?.max ?? 0) + 4 * steps };
                source.system.equipped = { carryType: "held", handsHeld: 1, inSlot: false };
                source.system.price = { value: {} };
                source.flags = { ...(source.flags ?? {}), [MOD]: { impulseShield: true, shieldBlock: true } };
                const [shield] = await actor.createEmbeddedDocuments("Item", [source]);
                shieldId = shield?.id ?? null;
            }
        }
    }

    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: item.name,
            img: item.img ?? stats.img,
            system: {
                slug: `${MOD}-${slug}`,
                description: { value: `<p>${esc(t("Armor.Effect", { name: item.name }))}</p>` },
                // With Assume Earth's Mantle it lasts as long as the Mantle does
                duration: linkedStance
                    ? { value: -1, unit: "unlimited", expiry: null, sustained: false }
                    : { value: 10, unit: "minutes", expiry: "turn-start", sustained: false },
                tokenIcon: { show: true },
                rules: [],
                context: effectContext(actor, tokenOf(actor), item, actor, tokenOf(actor)),
            },
            flags: { [MOD]: { armorImpulse: { slug, armorId: armor?.id ?? null, shieldId, oldArmorId: worn?.id ?? null, shatterOnCrit: !!stats.shatterOnCrit, linkedStance } } },
        },
    ]);
}

/** deleteItem: the armor impulse ended (expired, dismissed, shattered) */
export async function onArmorEffectDeleted(item, options, userId) {
    if (!item?.flags?.[MOD]?.armorImpulse || options?.[MOD]?.reverted) return;
    if (userId !== game.user.id) return;
    await endArmorImpulse(item.actor, item).catch((err) => warn("Could not end the armor impulse", err));
}

/** updateItem: an impulse shield that breaks or leaves the hand is gone */
export async function onImpulseShieldUpdated(item, _changes, _options, userId) {
    if (!item?.flags?.[MOD]?.impulseShield || userId !== game.user.id) return;
    const broken = item.isBroken ?? (item.system?.hp?.value ?? 1) <= Math.floor((item.system?.hp?.max ?? 0) / 2);
    const held = item.system?.equipped?.carryType === "held";
    if (broken || !held) {
        try {
            await item.delete();
        } catch {
            /* already gone */
        }
    }
}

/** GM: a critical hit shatters Metal Carapace */
export async function carapaceCritCheck(message) {
    const ctx = ctxOf(message);
    if (ctx?.type !== "damage-roll" || ctx.outcome !== "criticalSuccess") return;
    const target = resolveTokens([ctx.target?.token])[0];
    const effect = (target?.actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.armorImpulse?.shatterOnCrit);
    if (!effect || isDone(message, "carapace")) return;
    await markDone(message, "carapace");
    await effect.delete();
    await postNote(t("Chat.CarapaceShatters", { name: esc(target.name) }), { actor: target.actor });
}

/* -------------------------------------------- */
/*  Effects linked in an impulse's text          */
/* -------------------------------------------- */

const DEFER_TO_HEALING = new Set(["fresh-produce", "oceans-balm"]);

function linkedEffectUuids(item) {
    const out = [];
    for (const p of paragraphsOf(rawDescription(item))) {
        if (labelToDegree(p.label ?? "") || /^(?:level|heightened)\b/i.test(p.label ?? "")) continue;
        for (const tag of maskTags(p.html).tags) {
            if (tag.kind !== "UUID") continue;
            const uuid = tag.inner;
            if (!/effects\.Item\./.test(uuid)) continue;
            if (/Stance:|\(Move\)/i.test(`${uuid} ${tag.label}`)) continue;
            if (!out.includes(uuid)) out.push(uuid);
        }
    }
    return out;
}

/** GM: apply effects the impulse links (Spike Skin, Born to the Trees, Eternal Torch, Cyclonic Ascent…) */
export async function applyUseEffects(card, item, targets = null) {
    if (!setting("kinUseEffects")) return;
    const slug = slugOf(item);
    if (item.system?.selfEffect || DEFER_TO_HEALING.has(slug)) return;
    const uuids = linkedEffectUuids(item);
    if (!uuids.length) return;
    const kin = card.actor ?? item.actor;
    const kinToken = card.token ?? tokenOf(kin);
    let recipients = targets ?? resolveTokens(card.flags?.[MOD]?.targets ?? []);
    if (!recipients.length || slug === "cyclonic-ascent") recipients = [kinToken, ...recipients].filter(Boolean);
    const replaces = /again, any (?:existing|previous) one ends/i.test(rawDescription(item));
    for (const uuid of uuids) {
        const doc = await fromUuid(uuid).catch(() => null);
        if (doc?.type !== "effect") continue;
        if (replaces) await removeEffectEverywhere(doc, kin);
        for (const tok of recipients) {
            await addEffectFromUuid(tok.actor, uuid, { origin: kin, originToken: kinToken, item, token: tok }).catch((err) => warn(err));
        }
    }
}

async function removeEffectEverywhere(doc, origin) {
    for (const tok of canvas?.scene?.tokens ?? []) {
        const actor = tok.actor;
        const old = (actor?.itemTypes?.effect ?? []).filter(
            (e) => (e.sourceId === doc.uuid || e.name === doc.name) && (e.system?.context?.origin?.actor ?? origin.uuid) === origin.uuid,
        );
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id)).catch(() => {});
    }
}

/** GM, after healing from Ocean's Balm / Fresh Produce: its linked effect goes on the healed creature */
export async function afterHealing(item, token) {
    if (!DEFER_TO_HEALING.has(slugOf(item)) || !setting("kinUseEffects")) return;
    const kin = item.actor;
    for (const uuid of linkedEffectUuids(item)) {
        await addEffectFromUuid(token.actor, uuid, { origin: kin, originToken: tokenOf(kin), item, token }).catch((err) => warn(err));
    }
}

/* -------------------------------------------- */
/*  Variants and rolling impulse damage          */
/* -------------------------------------------- */

function wantsVariantPrompt(item, analysis) {
    if (analysis.variants.length < 2) return false;
    return !/both of the following|choose two/i.test(rawDescription(item));
}

/** The damage link the impulse deals when used (first save damage that isn't "at the start of its turn" etc.) */
export function useDamageLink(analysis, variant) {
    return analysis.links.find(
        (l) =>
            l.role === "save" && !l.textualSave && (l.variant == null || l.variant === variant) &&
            !/^(?:if|when|whenever|each time|the first time|at the (?:start|end))\b/.test(l.text) &&
            !(analysis.variants.length && l.variant == null && analysis.links.some((x) => x.role === "save" && x.variant)),
    );
}

/** User's client: an impulse card was posted */
export async function onUseCardMine(card, item) {
    const analysis = analyzeImpulse(item);
    const slug = slugOf(item);
    let variant = card.flags?.[MOD]?.variant ?? null;
    if (!variant && wantsVariantPrompt(item, analysis) && setting("kinVariantPrompt")) {
        variant = await choose({ title: item.name, content: t("Dialog.VariantPick"), options: analysis.variants.map((v) => ({ label: v, value: v })) });
        if (variant) {
            try {
                await card.update({ [`flags.${MOD}.variant`]: variant });
            } catch (err) {
                warn("Could not record the variant", err);
            }
        }
    }
    await useArmorImpulse(card, item).catch((err) => warn(err));
    await More.trackSustained(card, item).catch((err) => warn(err));
    if (slug === "magnetic-field") More.onMagneticFieldUsed(card, item).catch((err) => warn(err));
    if (slug === "drowning-mist") await More.onDrowningMistUsed(card, item).catch((err) => warn(err));
    if (slug === "assume-earths-mantle") More.onMantleUsed(card, item, useArmorImpulse).catch((err) => warn(err));

    if (slug === "lightning-rod") await card.actor?.setFlag(MOD, "lightningRod", { card: card.id });
    if (slug === "turn-the-wheel-of-seasons") await startSeasons(card, item, variant);
    if (slug === "dash-of-herbs") return dashOfHerbs(card, item);

    if (!setting("kinAutoRollDamage")) return;
    const link = useDamageLink(analysis, variant);
    if (link && !(analysis.variants.length && link.variant && !variant)) {
        // Area impulses with a save: place the area, let everyone save, then roll the damage
        if (analysis.saves.length && placesAreaFirst(item)) deferAreaDamage(card, item, link.raw);
        else {
            const targets = resolveTokens(card.flags?.[MOD]?.targets ?? [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean));
            await More.prepareDesertWind(card.actor ?? item.actor, item, targets).catch(() => null);
            await rollInlineDamage({ message: card, item, raw: link.raw });
        }
    } else if (!analysis.saves.length && !analysis.attack) {
        // Healing impulses roll right away (except the produce, which heals when eaten)
        const heal = analysis.links.find((l) => l.role === "heal" && (l.variant == null || l.variant === variant));
        if (heal && slug !== "fresh-produce" && slug !== "ambush-bladderwort" && slug !== "sea-glass-guardians") {
            await rollInlineDamage({ message: card, item, raw: heal.raw });
        }
    }
}

async function dashOfHerbs(card, item) {
    const analysis = analyzeImpulse(item);
    const kind = await choose({
        title: item.name,
        content: t("Dialog.DashPick"),
        options: ["confused", "disease", "poison", "sickened", "injuries"].map((v) => ({ label: t(`Dialog.Malady.${v}`), value: v })),
    });
    if (!kind || !setting("kinAutoRollDamage")) return;
    const heals = analysis.links.filter((l) => l.role === "heal");
    const link = kind === "injuries" ? heals.find((l) => /d10/.test(l.formula)) ?? heals[0] : heals.find((l) => /d8/.test(l.formula)) ?? heals[0];
    if (link) await rollInlineDamage({ message: card, item, raw: link.raw });
}

/** User's client: first hit of an impulse attack rolls its damage */
export async function onImpulseAttackMine(message, item) {
    if (!setting("kinAutoRollDamage")) return;
    const outcome = ctxOf(message)?.outcome;
    if (!["success", "criticalSuccess"].includes(outcome)) return;
    const group = groupOf(message);
    if (isDone(group, "attack-rolled")) return;
    const analysis = analyzeImpulse(item);
    const link = analysis.links.find((l) => l.role === "attack");
    if (!link) return;
    await markDone(group, "attack-rolled");
    await rollInlineDamage({ message: group, item, raw: link.raw });
}

/* -------------------------------------------- */
/*  Lightning Rod                               */
/* -------------------------------------------- */

/** preCreate of a blast attack: tie it to a Lightning Rod used just before */
export function tagLightningRod(message) {
    const pending = message.actor?.getFlag?.(MOD, "lightningRod");
    if (pending) message.updateSource({ [`flags.${MOD}.lightningRod`]: pending.card });
}

export async function lightningRodMine(message) {
    const cardId = message.flags?.[MOD]?.lightningRod;
    if (!cardId) return;
    await message.actor?.unsetFlag(MOD, "lightningRod").catch(() => {});
    const outcome = ctxOf(message)?.outcome;
    if (!["success", "criticalSuccess"].includes(outcome)) return;
    const card = game.messages.get(cardId);
    const item = card?.item;
    const link = item ? analyzeImpulse(item).links.find((l) => l.types.has("electricity")) : null;
    const target = resolveTokens([ctxOf(message).target?.token])[0];
    if (!link || !target) return;
    await rollInlineDamage({ message: card, item, raw: link.raw, targets: [target], extraFlags: { lightningRod: { mult: outcome === "criticalSuccess" ? 2 : 1 } } });
}

/** GM: the rod skewers the target */
export async function lightningRodGM(message) {
    if (!message.flags?.[MOD]?.lightningRod) return;
    const ctx = ctxOf(message);
    if (!["success", "criticalSuccess"].includes(ctx?.outcome)) return;
    const target = resolveTokens([ctx.target?.token])[0];
    if (!target?.actor || isDone(message, "rod")) return;
    await markDone(message, "rod");
    const value = isMetalCreature(target.actor) ? -2 : -1;
    const kin = message.actor;
    await target.actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("Effect.Skewered"),
            img: "icons/weapons/polearms/spear-simple-engraved.webp",
            system: {
                slug: `${MOD}-skewered`,
                description: { value: `<p>${t("Effect.SkeweredText")}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: true },
                rules: [
                    { key: "FlatModifier", selector: "ac", type: "circumstance", value, label: t("Effect.Skewered") },
                    { key: "FlatModifier", selector: "saving-throw", type: "circumstance", value, label: t("Effect.Skewered"), predicate: [{ or: ["item:trait:electricity", "item:damage:type:electricity"] }] },
                ],
                context: effectContext(kin, message.token, null, target.actor, target),
            },
            flags: { [MOD]: { skewered: true } },
        },
    ]);
}

/** GM: the extra electricity damage goes to the blast's target (doubled on a critical hit) */
export async function lightningRodDamage(message, item) {
    if (slugOf(item) !== "lightning-rod") return false;
    const mult = message.flags?.[MOD]?.lightningRod?.mult ?? 1;
    for (const tok of resolveTokens(message.flags?.[MOD]?.targets ?? [])) {
        if (isDone(message, `lr-${tok.id}`)) continue;
        await markDone(message, `lr-${tok.id}`);
        const roll = mult === 1 ? message.rolls[0] : message.rolls[0].alter(mult, 0);
        await applyRoll(roll, tok, { message });
    }
    return true;
}

/* -------------------------------------------- */
/*  Movement from save results                  */
/* -------------------------------------------- */

/** GM: things impulses do to a creature by result that move it */
export async function onSaveOutcome({ item, token, outcome, group }) {
    if (!setting("kinMovement")) return;
    const slug = slugOf(item);
    const kin = group.actor ?? item.actor;
    const kinToken = group.token ?? tokenOf(kin);
    const fail = outcome === "failure" || outcome === "criticalFailure";
    const crit = outcome === "criticalFailure";
    const from = kinToken ? tokenCenter(kinToken) : null;
    switch (slug) {
        case "roiling-mudslide":
            if (fail && from) {
                await moveToken(token, pushDestination(token, from, crit ? 10 : 5));
                await addNoteEffect(token, item, kin, t("Effect.Mud"), t("Effect.MudText"), { value: 0, unit: "rounds", expiry: "turn-end", targetTurn: true });
            }
            break;
        case "steam-knight":
            if (fail && from) await moveToken(token, pushDestination(token, from, 5));
            break;
        case "tumbling-lumber":
            if (fail) await pushOutOfArea(token, group, from);
            break;
        case "weight-of-stone":
            if (fail && (token.elevation ?? 0) > 0) {
                await moveToken(token, { elevation: Math.max(0, (token.elevation ?? 0) - (crit ? 80 : 40)) });
            }
            break;
        case "flinging-updraft":
            if (fail) await flingCreature(kin, token, crit ? 30 : 15);
            break;
        case "winter-sleet":
            if (fail) await setConditionAtLeast(token.actor, "prone");
            break;
    }
}

async function addNoteEffect(token, item, origin, name, text, duration) {
    const actor = token.actor;
    let effectDuration = { value: duration.value, unit: duration.unit, expiry: duration.expiry, sustained: false };
    let ctxOrigin = origin;
    if (duration.targetTurn) {
        const combat = game.combat;
        const combatant = actor.combatant;
        if (combat?.started && combatant) effectDuration.value = combat.turns.indexOf(combatant) > combat.turn ? 0 : 1;
        ctxOrigin = actor;
    }
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect", name, img: item.img,
            system: {
                slug: `${MOD}-${game.pf2e?.system?.sluggify?.(name) ?? "note"}`,
                description: { value: `<p>${esc(text)}</p>` },
                duration: effectDuration, tokenIcon: { show: true }, rules: [],
                context: effectContext(ctxOrigin, ctxOrigin === actor ? token : tokenOf(origin), item, actor, token),
            },
        },
    ]);
}

/** Tumbling Lumber: out of the line by the shortest way (sideways, square by square) */
async function pushOutOfArea(token, group, from) {
    const region = (canvas?.scene?.regions ?? []).find((r) => r.flags?.pf2e?.messageId === group.id);
    if (!region || !from) return;
    const size = gridSize();
    const c = tokenCenter(token);
    const dx = c.x - from.x;
    const dy = c.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const sides = [{ x: -dy / len, y: dx / len }, { x: dy / len, y: -dx / len }];
    for (let squares = 1; squares <= 4; squares++) {
        for (const side of sides) {
            const pos = { x: token.x + Math.round(side.x * squares) * size, y: token.y + Math.round(side.y * squares) * size };
            if (!inRegion(region, tokenCenter(token, pos), token.elevation)) return moveToken(token, pos);
        }
    }
}

async function flingCreature(kin, token, maxFeet) {
    const point = await askOwner(kin, { kind: "pickPoint", origin: tokenCenter(token), maxFeet, hint: t("Notify.PickFling", { name: token.name, feet: maxFeet }) });
    if (point) await moveToken(token, point);
}

/** User's client (owner of the kineticist): pick a square */
onAsk("pickPoint", (data) => pickPoint({ origin: data.origin, maxFeet: data.maxFeet ?? Infinity, hint: data.hint }));
onAsk("confirm", (data) => confirmDialog({ title: data.title, content: data.content }));
onAsk("choose", (data) => choose({ title: data.title, content: data.content, options: data.options }));

/** GM: a critical air blast pushes, an airborne earth target descends (the kineticist chooses how far) */
export async function critBlastMovement(message, element) {
    if (!setting("kinMovement")) return;
    const kin = message.actor;
    const target = resolveTokens([ctxOf(message)?.target?.token])[0];
    if (!target || !kin) return;
    if (element === "air") {
        const feet = await askOwner(kin, {
            kind: "choose", title: t("Dialog.PushTitle"), content: t("Dialog.PushPick", { name: target.name }),
            options: [10, 5].map((f) => ({ label: `${f} ft`, value: f })),
        });
        if (feet) await moveToken(target, pushDestination(target, tokenCenter(message.token ?? tokenOf(kin)), feet));
    } else if (element === "earth" && (target.elevation ?? 0) > 0) {
        const feet = await askOwner(kin, {
            kind: "choose", title: t("Dialog.DescendTitle"), content: t("Dialog.DescendPick", { name: target.name }),
            options: [20, 15, 10, 5].map((f) => ({ label: `${f} ft`, value: f })),
        });
        if (feet) await moveToken(target, { elevation: Math.max(0, (target.elevation ?? 0) - feet) });
    }
}

/** User's client: water impulse junction — move one affected creature 5 feet */
export async function waterJunction(actor, card) {
    if (!setting("kinMovement")) return;
    const tokens = resolveTokens([...(card?.flags?.[MOD]?.targets ?? []), ...(card?.flags?.[MOD]?.areaTargets ?? [])]);
    if (!tokens.length) return;
    const pick = tokens.length === 1
        ? tokens[0].uuid
        : await choose({ title: t("Dialog.WaterTitle"), content: t("Dialog.WaterPick"), options: tokens.map((tok) => ({ label: tok.name, value: tok.uuid })) });
    const token = resolveTokens([pick])[0];
    if (!token) return;
    const point = await pickPoint({ origin: tokenCenter(token), maxFeet: 10, hint: t("Notify.PickWater", { name: token.name }) });
    if (point) await moveToken(token, point);
}

/** User's client: Volcanic Escape and Flinging Updraft on a willing creature */
export async function selfMovementOnUse(card, item) {
    if (!setting("kinMovement")) return;
    const slug = slugOf(item);
    const actor = card.actor ?? item.actor;
    if (slug === "volcanic-escape") {
        const speed = actor.system?.movement?.speeds?.land?.value ?? actor.attributes?.speed?.total ?? 25;
        const me = card.token ?? tokenOf(actor);
        if (!me) return;
        const point = await pickPoint({ origin: tokenCenter(me), maxFeet: Math.floor(speed / 2), hint: t("Notify.PickLeap") });
        if (point) await moveToken(me, point);
    } else if (slug === "flinging-updraft") {
        for (const tok of resolveTokens(card.flags?.[MOD]?.targets ?? [])) {
            if (isEnemyOf(actor, tok.actor)) continue; // unwilling creatures save first
            const point = await pickPoint({ origin: tokenCenter(tok), maxFeet: 30, hint: t("Notify.PickFling", { name: tok.name, feet: 30 }) });
            if (point) await moveToken(tok, point);
        }
    }
}

/* -------------------------------------------- */
/*  Areas placed from impulse cards              */
/* -------------------------------------------- */

export function inRegion(region, point, elevation = 0) {
    try {
        if (typeof region.testPoint === "function") return !!region.testPoint({ x: point.x, y: point.y, elevation }, elevation);
    } catch {
        /* fall through */
    }
    try {
        return !!region.object?.testPoint?.({ x: point.x, y: point.y, elevation }, elevation);
    } catch {
        return false;
    }
}

const AREA_KINDS = {
    "rain-of-rust": { startTurn: "rainOfRust", inside: "rust" },
    "impenetrable-fog": { inside: "fog" },
    "infinite-expanse-of-bluest-heaven": { enter: "will", bound: true },
    "tree-of-duality": { enter: "tree", inside: "spores" },
    "turn-the-wheel-of-seasons": {},
};

/** GM: describe the area on the region so movement can be checked against it */
export async function tagRegion(region, group, item) {
    const analysis = analyzeImpulse(item);
    const hazard = analysis.links.find((l) => l.role === "other" && /moves? (?:into|through)|for every square|each time it moves/.test(l.text) && !l.healing);
    const slug = slugOf(item);
    const data = { item: item.uuid, slug, message: group.id, actor: group.actor?.uuid ?? item.actor?.uuid ?? null };
    if (hazard) data.hazard = hazard.formula;
    if (AREA_KINDS[slug]) data.kind = slug;
    if (!data.hazard && !data.kind) return;
    try {
        await region.update({ [`flags.${MOD}.area`]: data });
    } catch (err) {
        warn("Could not tag the area", err);
    }
    if (data.kind) {
        for (const tok of canvas?.scene?.tokens ?? []) {
            if (tok.actor && inRegion(region, tokenCenter(tok), tok.elevation)) await enterArea(region, tok, { placed: true });
        }
    }
}

function areaOf(region) {
    return region?.flags?.[MOD]?.area ?? null;
}

function areaKin(area) {
    try {
        return area?.actor ? fromUuidSync(area.actor) : null;
    } catch {
        return null;
    }
}

function areaItem(area) {
    try {
        return area?.item ? fromUuidSync(area.item) : null;
    } catch {
        return null;
    }
}

async function enterArea(region, token, { placed = false } = {}) {
    const area = areaOf(region);
    const kin = areaKin(area);
    const item = areaItem(area);
    if (!area?.kind || !kin || !item) return;
    const actor = token.actor;
    switch (area.kind) {
        case "rain-of-rust":
            if (isMetalCreature(actor)) await addAreaEffect(region, token, item, kin, { slug: "clumsy", value: 1 });
            break;
        case "impenetrable-fog":
            await addAreaEffect(region, token, item, kin, { slug: "concealed" });
            break;
        case "infinite-expanse-of-bluest-heaven": {
            if (actor === kin || (actor.system?.traits?.value ?? []).includes("air")) break;
            const group = game.messages.get(area.message);
            if (!group) break;
            const save = { saveType: "will", dc: impulseDC(kin, "kineticist"), item, origin: kin };
            if (isPlayerCreature(actor)) promptSave(token, save).catch((err) => warn(err));
            else await rollSaveFor(token, save);
            break;
        }
        case "tree-of-duality":
            if (isEnemyOf(kin, actor)) await addAreaEffect(region, token, item, kin, { slug: "dazzled" });
            break;
    }
}

async function leaveArea(region, token) {
    const area = areaOf(region);
    if (!area) return;
    const actor = token.actor;
    const mine = (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.region === region.id);
    if (area.kind === "tree-of-duality") {
        // dazzled until the start of its next turn after leaving
        for (const e of mine) await e.update({ "system.duration": { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, [`flags.${MOD}.region`]: null });
        return;
    }
    if (mine.length) await actor.deleteEmbeddedDocuments("Item", mine.map((e) => e.id)).catch(() => {});
    if (area.kind === "infinite-expanse-of-bluest-heaven") {
        const bound = (actor?.itemTypes?.effect ?? []).filter((e) => e.system?.context?.origin?.item === area.item && String(e.slug ?? e.system?.slug ?? "").startsWith(MOD));
        if (bound.length) await actor.deleteEmbeddedDocuments("Item", bound.map((e) => e.id)).catch(() => {});
    }
}

async function addAreaEffect(region, token, item, kin, { slug, value = null }) {
    const actor = token.actor;
    if ((actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.region === region.id && e.flags?.[MOD]?.areaCondition === slug)) return;
    const uuid = conditionUuid(slug);
    if (!uuid) return;
    const condition = game.pf2e?.ConditionManager?.getCondition?.(slug);
    const rule = { key: "GrantItem", uuid };
    if (value) rule.alterations = [{ mode: "override", property: "badge-value", value }];
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: `${item.name}: ${condition?.name ?? slug}${value ? ` ${value}` : ""}`,
            img: condition?.img ?? item.img,
            system: {
                slug: `${MOD}-area-${slug}`,
                description: { value: `<p>${t("Effect.AreaText", { name: esc(item.name) })}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: false },
                rules: [rule],
                context: effectContext(kin, tokenOf(kin), item, actor, token),
            },
            flags: { [MOD]: { region: region.id, areaCondition: slug } },
        },
    ]);
}

/** GM: an area was removed — its "while inside" effects go */
export async function onRegionDeleted(region) {
    if (!isActiveGM() || !areaOf(region)) return;
    for (const tok of region.parent?.tokens ?? canvas?.scene?.tokens ?? []) {
        const actor = tok.actor;
        const mine = (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.region === region.id);
        if (mine.length) await actor.deleteEmbeddedDocuments("Item", mine.map((e) => e.id)).catch(() => {});
    }
}

/* -------------------------------------------- */
/*  Token movement                              */
/* -------------------------------------------- */

const lastPos = new Map();

export function seedPositions() {
    for (const tok of canvas?.scene?.tokens ?? []) lastPos.set(tok.id, { x: tok.x, y: tok.y, elevation: tok.elevation ?? 0 });
}

export function onTokenCreated(doc) {
    lastPos.set(doc.id, { x: doc.x, y: doc.y, elevation: doc.elevation ?? 0 });
}

/** Grid squares entered along a straight move (start square excluded), as centers */
function squaresEntered(doc, from, to) {
    const size = gridSize(doc.parent);
    const a = tokenCenter(doc, from);
    const b = tokenCenter(doc, to);
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (size / 2)));
    const seen = new Set([`${Math.floor(a.x / size)},${Math.floor(a.y / size)}`]);
    const out = [];
    for (let i = 1; i <= steps; i++) {
        const p = { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps };
        const key = `${Math.floor(p.x / size)},${Math.floor(p.y / size)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ x: (Math.floor(p.x / size) + 0.5) * size, y: (Math.floor(p.y / size) + 0.5) * size });
    }
    return out;
}

const turnKey = () => {
    const c = game.combat;
    return c?.started ? `${c.id}:${c.round}:${c.turn}` : null;
};

/** GM: a token moved. Hazardous terrain, areas, auras, ice */
export async function onTokenMoved(doc, changes, options) {
    if (!isActiveGM() || !setting("enabled")) return;
    if (!("x" in changes || "y" in changes)) {
        if ("elevation" in changes) lastPos.set(doc.id, { ...(lastPos.get(doc.id) ?? { x: doc.x, y: doc.y }), elevation: doc.elevation });
        return;
    }
    const from = lastPos.get(doc.id);
    const to = { x: doc.x, y: doc.y, elevation: doc.elevation ?? 0 };
    lastPos.set(doc.id, to);
    if (!from || !doc.actor || options?.[MOD]?.forced) return;
    const path = squaresEntered(doc, from, to);
    if (!path.length) return;
    const fromCenter = tokenCenter(doc, from);
    const toCenter = tokenCenter(doc, to);
    try {
        await movedThroughAreas(doc, path, fromCenter, toCenter);
        await movedThroughAuras(doc, path, fromCenter, toCenter);
        await More.magneticMove(doc, fromCenter, toCenter, isMetalCreature);
        await movedWithEffects(doc);
    } catch (err) {
        warn("Error while checking a move", err);
    }
}

function hazardAllowed(kin, actor) {
    if (setting("kinHazardTargets") === "all") return actor !== kin;
    return isEnemyOf(kin, actor);
}

async function movedThroughAreas(doc, path, fromCenter, toCenter) {
    if (!setting("kinAreas")) return;
    for (const region of doc.parent?.regions ?? canvas?.scene?.regions ?? []) {
        const area = areaOf(region);
        if (!area) continue;
        const kin = areaKin(area);
        const elevation = doc.elevation ?? 0;
        if (area.hazard && kin && hazardAllowed(kin, doc.actor)) {
            const count = path.filter((p) => inRegion(region, p, elevation)).length;
            if (count > 0) {
                const item = areaItem(area);
                await rollAndApply(area.hazard, doc, {
                    rollData: item?.getRollData?.() ?? kin.getRollData?.() ?? {}, item, origin: kin, originToken: tokenOf(kin), mult: count,
                    flavor: t("Chat.HazardFlavor", { name: esc(item?.name ?? ""), target: esc(doc.name), count }),
                });
            }
        }
        if (area.kind) {
            const was = inRegion(region, fromCenter, elevation);
            const now = inRegion(region, toCenter, elevation);
            if (!was && (now || path.some((p) => inRegion(region, p, elevation)))) await enterArea(region, doc);
            if (was && !now) await leaveArea(region, doc);
            else if (!was && !now) await leaveArea(region, doc);
        }
    }
}

async function movedThroughAuras(doc, path, fromCenter, toCenter) {
    if (!setting("kinAuraStances")) return;
    const actor = doc.actor;
    const tk = turnKey();
    for (const k of kineticistsOnScene()) {
        if (k.actor === actor) continue;
        const center = tokenCenter(k.token);
        const within = (p) => feetBetween(p, center) <= k.radius;
        const wasIn = within(fromCenter);
        const entered = !wasIn && path.some(within);
        const allowed = setting("kinStanceTargets") === "all" || isEnemyOf(k.actor, actor);

        // Ravel of Thorns: hazardous squares inside the aura
        const ravel = stanceEffect(k.actor, "stance-ravel-of-thorns");
        if (ravel && allowed) {
            const count = path.filter((p) => within(p) && feetBetween(p, center) > 0).length;
            if (count) {
                const feat = featOf(k.actor, "ravel-of-thorns");
                const amount = Math.floor(((k.actor.level ?? 4) - 4) / 4) + 2;
                await rollAndApply(`${amount}[piercing]`, doc, {
                    item: feat, origin: k.actor, originToken: k.token, mult: count,
                    flavor: t("Chat.HazardFlavor", { name: esc(feat?.name ?? "Ravel of Thorns"), target: esc(doc.name), count }),
                });
            }
            if (!within(toCenter)) {
                const slow = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.ravel === k.actor.uuid);
                if (slow.length) await actor.deleteEmbeddedDocuments("Item", slow.map((e) => e.id)).catch(() => {});
            }
        }

        // Winter Sleet: moving on the ice (a Step doesn't count)
        const sleet = stanceEffect(k.actor, "stance-winter-sleet");
        if (sleet && allowed && (path.some(within) || within(toCenter)) && feetBetween(fromCenter, toCenter) > gridDistance()) {
            await iceSlip(k, doc);
        }

        if (!entered || !allowed) continue;
        const once = (key) => {
            const flagKey = `entered.${key}.${doc.id}`;
            if (tk && k.actor.getFlag(MOD, flagKey) === tk) return false;
            if (tk) k.actor.setFlag(MOD, flagKey, tk).catch(() => {});
            return true;
        };
        const nimbus = stanceEffect(k.actor, "stance-thermal-nimbus");
        if (nimbus && once("nimbus")) {
            const amount = Math.floor((k.actor.level ?? 0) / 2);
            const type = k.actor.flags?.system?.kineticist?.thermalNimbus || "fire";
            if (amount > 0) await rollAndApply(`${amount}[${type}]`, doc, { origin: k.actor, originToken: k.token, item: nimbus, flavor: t("Chat.AuraFlavor", { name: esc(nimbus.name), target: esc(doc.name) }) });
        }
        const crown = stanceEffect(k.actor, "stance-crowned-in-tempests-fury");
        if (crown && once("crown")) {
            await rollAndApply("2d12[electricity]", doc, { origin: k.actor, originToken: k.token, item: crown, flavor: t("Chat.AuraFlavor", { name: esc(crown.name), target: esc(doc.name) }) });
        }
        if (stanceEffect(k.actor, "stance-drifting-pollen")) await driftingPollen(k, doc);
    }
}

async function iceSlip(k, doc) {
    const actor = doc.actor;
    const tk = turnKey() ?? `${Date.now()}`;
    const key = `ice.${doc.id}`;
    if (k.actor.getFlag(MOD, key) === tk) return;
    await k.actor.setFlag(MOD, key, tk);
    const dc = (impulseDC(k.actor, "kineticist") ?? 10) - 2;
    const feat = featOf(k.actor, "winter-sleet");
    const save = { saveType: "reflex", dc, item: feat, origin: k.actor, extraRollOptions: [`${MOD}:ice`] };
    const falls = async (degree) => {
        if (degree === null || degree > 1) return;
        await setConditionAtLeast(actor, "prone");
        await postNote(t("Chat.IceFalls", { target: esc(doc.name) }), { actor: k.actor });
    };
    if (isPlayerCreature(actor)) {
        // The player rolls Reflex or Acrobatics themselves; the result is applied when they do
        promptSave(doc, { ...save, alternatives: ["acrobatics"] }).then(falls).catch((err) => warn(err));
        return;
    }
    const roll = await rollSaveFor(doc, save);
    await falls(typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : null);
}

/** Ghosts in the Storm (Move) and Kindle Inner Flames: a move action by an affected creature */
async function movedWithEffects(doc) {
    const actor = doc.actor;
    if (hasEffect(actor, EFFECT_IDS.ghosts, "Effect: Ghosts in the Storm") && !hasEffect(actor, EFFECT_IDS.ghostsMove, "Effect: Ghosts in the Storm (Move)")) {
        const origin = hasEffect(actor, EFFECT_IDS.ghosts, "Effect: Ghosts in the Storm")?.origin ?? null;
        await addEffectFromUuid(actor, featEffect(EFFECT_IDS.ghostsMove), { origin: actor, token: doc, replace: false }).catch((err) => warn(err));
        void origin;
    }
    const kindle = hasEffect(actor, EFFECT_IDS.kindle, "Effect: Kindle Inner Flames") ?? stanceEffect(actor, "stance-kindle-inner-flames");
    if (kindle && !(actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.kindleMoved)) {
        const level = kindle.origin?.level ?? kindle.system?.context?.origin?.level ?? actor.level ?? 1;
        const flaming = level >= 12;
        await actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Effect.KindleMoved"),
                img: "icons/magic/fire/flame-burning-hand-orange.webp",
                system: {
                    slug: `${MOD}-kindle-moved`,
                    description: { value: `<p>${t("Effect.KindleMovedText")}</p>` },
                    duration: { value: 0, unit: "rounds", expiry: "turn-end", sustained: false },
                    tokenIcon: { show: true },
                    rules: flaming
                        ? [{ key: "AdjustStrike", mode: "add", property: "property-runes", value: "flaming" }]
                        : [{ key: "FlatModifier", selector: "strike-damage", damageType: "fire", value: 2, label: "Kindle Inner Flames" }],
                    context: effectContext(actor, doc, null, actor, doc),
                },
                flags: { [MOD]: { kindleMoved: true } },
            },
        ]);
    }
}

/* -------------------------------------------- */
/*  Start / end of turn                         */
/* -------------------------------------------- */

/** GM: start of a creature's turn inside areas and auras (Rain of Rust, Ravel of Thorns, Steam Knight, seasons) */
export async function startOfTurnExtras(combatant) {
    const actor = combatant?.actor;
    const token = combatant?.token ?? tokenOf(actor);
    if (!actor || !token) return;

    // Rain of Rust: a metal creature in the rain at the start of its turn takes the damage (with a save)
    if (setting("kinAreas")) {
        for (const region of token.parent?.regions ?? canvas?.scene?.regions ?? []) {
            const area = areaOf(region);
            if (area?.kind !== "rain-of-rust" || !inRegion(region, tokenCenter(token), token.elevation ?? 0)) continue;
            if (!isMetalCreature(actor)) continue;
            const kin = areaKin(area);
            const item = areaItem(area);
            const card = game.messages.get(area.message);
            if (!kin || !item || !card) continue;
            const save = { saveType: "fortitude", dc: impulseDC(kin, "kineticist"), item, origin: kin };
            if (isPlayerCreature(actor)) promptSave(token, save).catch((err) => warn(err));
            else await rollSaveFor(token, save);
            const link = analyzeImpulse(item).links.find((l) => l.role === "save");
            if (link) await askOwner(kin, { kind: "rollLink", message: card.id, raw: link.raw, targets: [token.uuid] });
        }
    }

    // Ravel of Thorns: starting its turn in the thorns → −10-foot speed penalty until it leaves
    for (const k of kineticistsOnScene()) {
        if (k.actor === actor || !stanceEffect(k.actor, "stance-ravel-of-thorns")) continue;
        if (!(setting("kinStanceTargets") === "all" || isEnemyOf(k.actor, actor))) continue;
        if (feetBetween(tokenCenter(token), tokenCenter(k.token)) > k.radius) continue;
        if ((actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.ravel === k.actor.uuid)) continue;
        await actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Effect.Ravel"),
                img: "icons/magic/nature/root-vine-thorned-coil-green.webp",
                system: {
                    slug: `${MOD}-ravel`,
                    description: { value: `<p>${t("Effect.RavelText")}</p>` },
                    duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                    tokenIcon: { show: true },
                    rules: [{ key: "FlatModifier", selector: "all-speeds", type: "circumstance", value: -10, label: "Ravel of Thorns" }],
                    context: effectContext(k.actor, k.token, null, actor, token),
                },
                flags: { [MOD]: { ravel: k.actor.uuid } },
            },
        ]);
    }

    // The kineticist's own turn
    if (actor.isOfType?.("character")) {
        await steamKnight(actor, token);
        await advanceSeasons(actor);
    }
}

/** Steam Knight: emit steam at the start of your turn (asks first; it's optional) */
async function steamKnight(actor, token) {
    if (!stanceEffect(actor, "stance-steam-knight") || !auraActive(actor)) return;
    const feat = featOf(actor, "steam-knight");
    if (!feat) return;
    const radius = Number(actor.flags?.system?.kineticist?.auraRadius) || 10;
    const inside = (token.parent?.tokens ?? []).filter(
        (tok) => tok.actor && tok.actor !== actor && feetBetween(tokenCenter(tok), tokenCenter(token)) <= radius &&
            (setting("kinStanceTargets") === "all" || isEnemyOf(actor, tok.actor)),
    );
    if (!inside.length) return;
    const yes = await askOwner(actor, { kind: "confirm", title: feat.name, content: t("Dialog.Steam", { count: inside.length }) });
    if (!yes) return;
    await askOwner(actor, { kind: "useAndRoll", item: feat.uuid, linkIndex: 1, targets: inside.map((tok) => tok.uuid) });
}

/* -- Turn the Wheel of Seasons -- */

const SEASONS = ["Spring", "Summer", "Autumn", "Winter"];

async function startSeasons(card, item, variant) {
    const season = variant ?? SEASONS[0];
    await card.actor?.setFlag(MOD, "seasons", { card: card.id, item: item.uuid, index: SEASONS.indexOf(season), left: 3 });
    await applySeason(card, item, season);
}

async function advanceSeasons(actor) {
    const state = actor.getFlag(MOD, "seasons");
    if (!state) return;
    if (state.left <= 0) {
        await actor.unsetFlag(MOD, "seasons");
        return;
    }
    const card = game.messages.get(state.card);
    let item = null;
    try {
        item = fromUuidSync(state.item);
    } catch {
        item = null;
    }
    if (!card || !item) return actor.unsetFlag(MOD, "seasons");
    const index = (state.index + 1) % 4;
    await actor.setFlag(MOD, "seasons", { ...state, index, left: state.left - 1 });
    await card.update({ [`flags.${MOD}.variant`]: SEASONS[index] });
    await postNote(t("Chat.Season", { season: SEASONS[index] }), { actor });
    await applySeason(card, item, SEASONS[index]);
}

/** GM side of a season: allies' temporary HP in spring, saves for enemies in the cube, winter's damage */
async function applySeason(card, item, season) {
    const kin = card.actor ?? item.actor;
    const region = (canvas?.scene?.regions ?? []).find((r) => r.flags?.pf2e?.messageId === card.id);
    const inside = (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && (!region || inRegion(region, tokenCenter(tok), tok.elevation ?? 0)));
    const allies = inside.filter((tok) => !isEnemyOf(kin, tok.actor));
    const enemies = inside.filter((tok) => isEnemyOf(kin, tok.actor));
    if (season === "Spring") {
        for (const tok of allies) {
            await asGM({ action: "tempHP", actor: tok.actor.uuid, token: tok.uuid, value: 20, origin: kin.uuid, item: item.uuid });
        }
        return;
    }
    const saveType = season === "Autumn" ? "fortitude" : "reflex";
    for (const tok of enemies) {
        if (isPlayerCreature(tok.actor)) {
            promptSave(tok, { saveType, dc: impulseDC(kin, "kineticist"), item, origin: kin }).catch((err) => warn(err));
            continue;
        }
        await asGM({ action: "save", token: tok.uuid, saveType, item: item.uuid, origin: kin.uuid });
    }
    if (season === "Autumn") {
        for (const tok of inside) await asGM({ action: "concealed", token: tok.uuid, origin: kin.uuid, item: item.uuid });
    }
    if (season === "Winter" && setting("kinAutoRollDamage")) {
        const link = analyzeImpulse(item).links.find((l) => l.role === "save" && l.variant === "Winter");
        if (link) await rollInlineDamage({ message: card, item, raw: link.raw, targets: enemies });
    }
}

onGM("tempHP", async ({ actor, token, value, origin, item }) => {
    const target = await fromUuid(actor);
    const kin = await fromUuid(origin);
    const tok = await fromUuid(token);
    const source = await fromUuid(item);
    if (!target) return;
    await target.createEmbeddedDocuments("Item", [
        {
            type: "effect", name: `${source?.name ?? ""}: Spring`, img: source?.img,
            system: {
                slug: `${MOD}-spring`, description: { value: `<p>${t("Effect.Spring")}</p>` },
                duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, tokenIcon: { show: true },
                rules: [{ key: "TempHP", value }], context: effectContext(kin, tokenOf(kin), source, target, tok),
            },
        },
    ]);
});

onGM("save", async ({ token, saveType, item, origin }) => {
    const tok = await fromUuid(token);
    const source = await fromUuid(item);
    const kin = await fromUuid(origin);
    if (tok && source && kin) await rollSaveFor(tok, { saveType, dc: impulseDC(kin, "kineticist"), item: source, origin: kin });
});

onGM("concealed", async ({ token, origin, item }) => {
    const tok = await fromUuid(token);
    const kin = await fromUuid(origin);
    const source = await fromUuid(item);
    const uuid = conditionUuid("concealed");
    if (!tok?.actor || !uuid) return;
    await tok.actor.createEmbeddedDocuments("Item", [
        {
            type: "effect", name: `${source?.name ?? ""}: Concealed`, img: source?.img,
            system: {
                slug: `${MOD}-autumn`, description: { value: `<p>${t("Effect.Autumn")}</p>` },
                duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, tokenIcon: { show: false },
                rules: [{ key: "GrantItem", uuid }], context: effectContext(kin, tokenOf(kin), source, tok.actor, tok),
            },
        },
    ]);
});

/** Owner's client: post an impulse's card and roll one of its damage links (Steam Knight) */
onAsk("useAndRoll", async ({ item, linkIndex = 0, targets = [] }) => {
    const feat = await fromUuid(item);
    if (!feat) return null;
    const card = await feat.toMessage(null, { create: false });
    const source = card?.toObject?.() ?? null;
    if (!source) return null;
    foundry.utils.setProperty(source, `flags.${MOD}.targets`, targets);
    const created = await ChatMessage.create(source);
    const links = analyzeImpulse(feat).links.filter((l) => l.role === "save");
    const link = links[linkIndex] ?? links[0];
    if (link) await rollInlineDamage({ message: created, item: feat, raw: link.raw, targets: resolveTokens(targets) });
    return true;
});

onAsk("rollLink", async ({ message, raw, targets = [] }) => {
    const card = game.messages.get(message);
    const item = card?.item;
    if (!item) return null;
    return rollInlineDamage({ message: card, item, raw, targets: resolveTokens(targets) });
});

/* -------------------------------------------- */
/*  Damage being applied: reactions and triggers */
/* -------------------------------------------- */

function reactionAvailable(actor) {
    const api = game.modules.get(SHIELD_MOD)?.api;
    if (moduleActive(SHIELD_MOD) && api?.isReactionAvailable) return api.isReactionAvailable(actor, "general");
    const round = roundKey();
    return !round || actor.getFlag(MOD, "reactionRound") !== round;
}

async function spendReaction(actor, what) {
    const api = game.modules.get(SHIELD_MOD)?.api;
    if (moduleActive(SHIELD_MOD) && api?.markReactionUsed) return api.markReactionUsed(actor, "general", what);
    const round = roundKey();
    if (round) await actor.setFlag(MOD, "reactionRound", round);
}

function instancesOf(damage) {
    return (damage?.instances ?? []).filter((i) => !i.persistent).map((i) => ({ type: String(i.type), total: i.total ?? 0 }));
}

function attackerFrom(params) {
    const item = params?.item ?? null;
    const actor = item?.actor ?? null;
    const isStrike = !!item && (item.type === "weapon" || item.type === "melee");
    const traits = traitsOf(item);
    const melee = isStrike && (item.isMelee ?? !item.isRanged);
    const reach = traits.some((tr) => tr === "reach" || tr.startsWith("reach-"));
    const unarmed = traits.includes("unarmed") || item?.category === "unarmed";
    return { item, actor, isStrike, closeMelee: isStrike && (unarmed || (melee && !reach)) };
}

/**
 * libWrapper on applyDamage. Before: Shattershields' plates soak a physical attack.
 * After: Spike Skin's spikes and lost minutes, Sea Glass Guardians, and reaction prompts
 * (the damage is applied first and the prevented part is given back if the reaction is used).
 */
export function wrapApplyDamage() {
    const target = "CONFIG.Actor.documentClass.prototype.applyDamage";
    const wrapper = async function (wrapped, params = {}) {
        if (!setting("enabled") || typeof params?.damage !== "object" || !params.damage?.instances) return wrapped(params);
        const actor = this;
        const token = params.token ?? tokenOf(actor);
        let damage = params.damage;
        try {
            damage = await shatterPlates(actor, damage, params) ?? damage;
        } catch (err) {
            warn("Shattershields", err);
        }
        // applyDamage runs on a contextual copy of the actor: read HP from the real one
        const real = (() => {
            try {
                return fromUuidSync(actor.uuid) ?? actor;
            } catch {
                return actor;
            }
        })();
        const hpOf = (a) => (a.hitPoints?.value ?? a.system?.attributes?.hp?.value ?? 0) + (a.system?.attributes?.hp?.temp ?? 0);
        const hpBefore = hpOf(real);
        const result = await wrapped({ ...params, damage });
        const hpAfter = hpOf(real);
        const lost = Math.max(0, hpBefore - hpAfter);
        const info = { actor: real, token, damage, params, lost, hpAfter: real.hitPoints?.value ?? real.system?.attributes?.hp?.value ?? 0 };
        afterDamage(info).catch((err) => warn("After damage", err));
        for (const fn of afterDamageHandlers) Promise.resolve(fn(info)).catch((err) => warn("After damage", err));
        return result;
    };
    if (globalThis.libWrapper) libWrapper.register(MOD, target, wrapper, "WRAPPER");
}

async function shatterPlates(actor, damage, params) {
    if (!setting("kinDamageTriggers")) return null;
    const attacker = attackerFrom(params);
    if (!attacker.isStrike) return null;
    const holder = hasEffect(actor, EFFECT_IDS.shattershields, "Effect: Shattershields");
    const own = stanceEffect(actor, "stance-shattershields");
    if (!holder && !own) return null;
    const kin = own ? actor : holder?.origin ?? (holder?.system?.context?.origin?.actor ? fromUuidSync(holder.system.context.origin.actor) : null);
    const stance = own ?? stanceEffect(kin, "stance-shattershields");
    if (!kin || !stance) return null;
    const plates = stance.flags?.[MOD]?.plates ?? 4;
    if (plates <= 0) return null;
    const physical = instancesOf(damage).filter((i) => PHYSICAL.includes(i.type)).reduce((a, i) => a + i.total, 0);
    if (!physical) return null;
    const hardness = 5 + Math.max(0, Math.floor(((kin.level ?? 12) - 12) / 2));
    const reduced = subtractFrom(damage, (type) => PHYSICAL.includes(type), Math.min(hardness, physical));
    const broke = physical > hardness;
    if (broke) await asGM({ action: "plates", effect: stance.uuid, plates: plates - 1 });
    await postNote(t(broke ? "Chat.PlateBreaks" : "Chat.PlateHolds", { name: esc(actor.name), hardness, left: broke ? plates - 1 : plates }), { actor: kin });
    return reduced;
}

onGM("plates", async ({ effect, plates }) => {
    const doc = await fromUuid(effect);
    if (doc) await doc.update({ [`flags.${MOD}.plates`]: Math.max(0, plates) });
});

async function afterDamage({ actor, token, damage, params, lost }) {
    const attacker = attackerFrom(params);
    if (setting("kinDamageTriggers")) {
        await spikeSkinAfter(actor, token, damage, attacker, lost);
        await seaGlassAfter(actor, token, params, lost);
    }
    if (setting("kinReactions") && lost > 0 && actor.isOfType?.("character")) await reactionsAfter(actor, token, damage, params, attacker, lost);
}

async function spikeSkinAfter(actor, token, damage, attacker, lost) {
    const effect = hasEffect(actor, EFFECT_IDS.spikeSkin, "Effect: Spike Skin");
    if (!effect || lost <= 0) return;
    const physical = instancesOf(damage).some((i) => PHYSICAL.includes(i.type) && i.total > 0);
    if (!physical) return;
    // each time the target takes physical damage, a minute comes off
    await asGM({ action: "spikeMinute", effect: effect.uuid });
    if (attacker.closeMelee && attacker.actor && attacker.actor !== actor) {
        const originUuid = effect.system?.context?.origin?.actor;
        let kin = null;
        try {
            kin = originUuid ? fromUuidSync(originUuid) : null;
        } catch {
            kin = null;
        }
        const lvl = kin?.level ?? actor.level ?? 8;
        const amount = Math.max(2, Math.floor((lvl - 8) / 2) * 2 + 2);
        const attackerToken = tokenOf(attacker.actor);
        if (attackerToken) await asGM({ action: "damage", token: attackerToken.uuid, formula: `${amount}[piercing]`, flavor: t("Chat.SpikeFlavor", { name: esc(actor.name), target: esc(attackerToken.name) }), origin: kin?.uuid ?? actor.uuid });
    }
}

onGM("spikeMinute", async ({ effect }) => {
    const doc = await fromUuid(effect);
    if (!doc) return;
    const value = (doc.system?.duration?.value ?? 10) - 1;
    if (value <= 0) await doc.delete();
    else await doc.update({ "system.duration.value": value });
});

onGM("damage", async ({ token, formula, flavor, origin }) => {
    const tok = await fromUuid(token);
    const kin = origin ? await fromUuid(origin) : null;
    if (tok) await rollAndApply(formula, tok, { origin: kin, originToken: tokenOf(kin), flavor });
});

onGM("heal", async ({ token, amount }) => {
    const tok = await fromUuid(token);
    if (tok?.actor && amount > 0) await tok.actor.applyDamage({ damage: -amount, token: tok, skipIWR: true, rollOptions: new Set(), shieldBlockRequest: false });
});

/* -- Sea Glass Guardians -- */

const seaGlassPending = new Map();

/** GM, on a critical hit against / critical failed save by a protected creature: remember it until the damage lands */
export async function seaGlassTrigger(message) {
    if (!setting("kinDamageTriggers")) return;
    const ctx = ctxOf(message);
    let token = null;
    if (ctx?.type === "attack-roll" && ctx.outcome === "criticalSuccess") token = resolveTokens([ctx.target?.token])[0];
    else if (ctx?.type === "saving-throw" && ctx.outcome === "criticalFailure") {
        token = tokenOfCheckMessage(message);
        const origin = ctx.origin?.actor ? (() => { try { return fromUuidSync(ctx.origin.actor); } catch { return null; } })() : null;
        if (origin && token?.actor && !isEnemyOf(token.actor, origin)) return;
    }
    const actor = token?.actor;
    if (!actor) return;
    const kin = seaGlassKin(actor);
    if (!kin) return;
    seaGlassPending.set(actor.uuid, { token, kin, at: Date.now() });
    // a critical hit that deals no damage still counts: check again shortly
    setTimeout(() => seaGlassResolve(actor).catch((err) => warn(err)), 6000);
}

function seaGlassKin(actor) {
    if (stanceEffect(actor, "stance-sea-glass-guardians")) return actor;
    const e = hasEffect(actor, EFFECT_IDS.seaGlass, "Effect: Sea Glass Guardians");
    if (!e) return null;
    const uuid = e.system?.context?.origin?.actor;
    try {
        return e.origin ?? (uuid ? fromUuidSync(uuid) : null);
    } catch {
        return null;
    }
}

async function seaGlassAfter(actor) {
    if (seaGlassPending.has(actor.uuid)) await seaGlassResolve(actor);
}

async function seaGlassResolve(actor) {
    const pending = seaGlassPending.get(actor.uuid);
    if (!pending) return;
    seaGlassPending.delete(actor.uuid);
    const hp = actor.hitPoints?.value ?? actor.system?.attributes?.hp?.value ?? 0;
    if (hp <= 0) return;
    const kin = pending.kin;
    const stance = stanceEffect(kin, "stance-sea-glass-guardians");
    const feat = featOf(kin, "sea-glass-guardians");
    if (!stance || !feat) return;
    const link = analyzeImpulse(feat).links.find((l) => l.role === "heal");
    const RollClass = damageRollClass();
    if (!link || !RollClass) return;
    const roll = await new RollClass(link.formula, feat.getRollData?.() ?? {}).evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: kin }), flavor: t("Chat.SeaGlass", { target: esc(pending.token.name) }), flags: { [MOD]: { display: true } } });
    await asGM({ action: "heal", token: pending.token.uuid, amount: roll.total });
    await asGM({ action: "deleteItem", uuid: stance.uuid });
}

onGM("deleteItem", async ({ uuid }) => {
    const doc = await fromUuid(uuid);
    if (doc) await doc.delete();
});

/* -- Reactions: Deflecting Wave, Consume Power, Calcifying Sand, Volcanic Escape -- */

async function reactionsAfter(actor, token, damage, params, attacker, lost) {
    if (!reactionAvailable(actor)) return;
    const inst = instancesOf(damage);
    const level = actor.level ?? 1;
    const enemy = attacker.actor ? isEnemyOf(actor, attacker.actor) : (params.rollOptions?.has?.("origin:enemy") ?? true);
    const options = [];

    const wave = featOf(actor, "deflecting-wave");
    if (wave && enemy && !actor.hasCondition?.("off-guard")) {
        const candidates = inst.filter((i) => ["acid", "bludgeoning", "fire", "slashing"].includes(i.type) && i.total > 0);
        const best = candidates
            .map((i) => ({ ...i, value: ["acid", "fire"].includes(i.type) ? level * 2 : level }))
            .map((i) => ({ ...i, prevented: Math.min(i.total, i.value) }))
            .sort((a, b) => b.prevented - a.prevented)[0];
        if (best) options.push({ feat: wave, prevented: best.prevented, label: t("Reaction.Wave", { type: best.type, value: best.value }) });
    }
    const consume = featOf(actor, "consume-power");
    if (consume) {
        const best = inst
            .filter((i) => ["acid", "electricity", "fire", "sonic"].includes(i.type) && i.total > 0)
            .map((i) => ({ ...i, prevented: Math.min(i.total, level) }))
            .sort((a, b) => b.prevented - a.prevented)[0];
        if (best) options.push({ feat: consume, prevented: best.prevented, label: t("Reaction.Consume", { type: best.type, value: level }), consume: true });
    }
    const sand = featOf(actor, "calcifying-sand");
    if (sand && attacker.closeMelee && attacker.actor && enemy) {
        const physical = inst.filter((i) => PHYSICAL.includes(i.type)).reduce((a, i) => a + i.total, 0);
        options.push({ feat: sand, prevented: Math.min(physical, level), label: t("Reaction.Sand", { value: level }), card: true, target: attacker.actor });
    }
    const escape = featOf(actor, "volcanic-escape");
    if (escape && attacker.actor && enemy && auraActive(actor)) {
        const radius = Number(actor.flags?.system?.kineticist?.auraRadius) || 10;
        const attackerToken = tokenOf(attacker.actor);
        if (attackerToken && token && distanceBetween(token, attackerToken) <= radius) {
            options.push({ feat: escape, prevented: 0, label: t("Reaction.Escape"), card: true, target: attacker.actor });
        }
    }
    if (!options.length) return;

    const answer = await askOwner(actor, {
        kind: "choose",
        title: t("Reaction.Title"),
        content: t("Reaction.Content", { name: esc(actor.name), damage: lost }),
        options: options.map((o, i) => ({ label: o.label, value: i })),
    }, 30_000);
    if (answer === null || answer === undefined) return;
    const pick = options[answer];
    if (!pick) return;
    await spendReaction(actor, pick.feat.name);
    const refund = Math.min(pick.prevented, lost);
    if (refund > 0) {
        await asGM({ action: "heal", token: token.uuid, amount: refund });
        await postNote(t("Chat.ReactionRefund", { name: esc(actor.name), feat: esc(pick.feat.name), amount: refund }), { actor });
    }
    if (pick.consume && refund > 0) await asGM({ action: "effect", actor: actor.uuid, uuid: featEffect(EFFECT_IDS.consumePower) });
    if (pick.card) {
        const targetToken = tokenOf(pick.target);
        await askOwner(actor, { kind: "useCard", item: pick.feat.uuid, targets: targetToken ? [targetToken.uuid] : [] });
    }
}

onGM("effect", async ({ actor, uuid }) => {
    const doc = await fromUuid(actor);
    if (doc) await addEffectFromUuid(doc, uuid, { origin: doc, token: tokenOf(doc) });
});

/** Owner's client: post an impulse's card with targets (the rest of the automation takes it from there) */
onAsk("useCard", async ({ item, targets = [] }) => {
    const feat = await fromUuid(item);
    if (!feat) return null;
    const card = await feat.toMessage(null, { create: false });
    const source = card?.toObject?.() ?? null;
    if (!source) return null;
    foundry.utils.setProperty(source, `flags.${MOD}.targets`, targets);
    await ChatMessage.create(source);
    return true;
});

/* -- Winter Sleet's slowing rider -- */

/** GM: a creature on the ice critically hit by / critically failing against a water impulse is Slowed 1 */
export async function winterSleetRider({ item, token, outcome, kin, kind }) {
    if (!kin || !token?.actor) return;
    const water = kind === "blast" ? item === "water" : traitsOf(item).includes("water");
    if (!water) return;
    if (!((kind === "save" && outcome === "criticalFailure") || (kind !== "save" && outcome === "criticalSuccess"))) return;
    if (!stanceEffect(kin, "stance-winter-sleet") || !auraActive(kin)) return;
    const kinToken = tokenOf(kin);
    const radius = Number(kin.flags?.system?.kineticist?.auraRadius) || 10;
    if (!kinToken || feetBetween(tokenCenter(token), tokenCenter(kinToken)) > radius || (token.elevation ?? 0) > 0) return;
    await applyLinksAndConditions({
        links: [], plain: [{ slug: "slowed", value: 1, duration: { value: 0, unit: "rounds", expiry: "turn-end", sustained: false, targetTurn: true } }],
        token, item: featOf(kin, "winter-sleet"), sourceName: "Winter Sleet", degree: outcome, origin: kin, originToken: kinToken,
    });
}

export const _testExtra = { useDamageLink, linkedEffectUuids, squaresEntered, highestArmorCategory };

/* -------------------------------------------- */
/*  Channel Elements: the free 1-action impulse  */
/* -------------------------------------------- */

/** User's client, after Channel Elements activated the aura: offer the 1-action Elemental Blast or stance impulse */
export async function channelElementsFreeAction(actor) {
    if (!setting("kinChannelFreeAction") || !actor) return;
    const Blast = game.pf2e?.ElementalBlast;
    let configs = [];
    try {
        configs = (Blast ? new Blast(actor).configs : [])?.filter((c) => c && c.ready !== false && c.element) ?? [];
    } catch (err) {
        warn("Could not read the blasts", err);
    }
    const stances = (actor.itemTypes?.feat ?? []).filter((f) => {
        const tr = traitsOf(f);
        return tr.includes("impulse") && tr.includes("stance") && f.system?.actionType?.value === "action" && Number(f.system?.actions?.value) === 1;
    });
    if (!configs.length && !stances.length) return;

    const target = [...(game.user.targets ?? [])][0] ?? null;
    const types = Object.fromEntries(configs.map((c) => [c.element, (c.damageTypes ?? []).map((d) => ({ value: d.value ?? d, label: d.label ?? d.value ?? d, selected: !!d.selected }))]));
    const elementOptions = configs.map((c, i) => `<option value="${esc(c.element)}" ${i === 0 ? "selected" : ""}>${esc(c.label ? game.i18n.localize(c.label) : c.element)}</option>`).join("");
    const content = `<div class="pnca-channel">
        <p>${t("Channel.Intro")}</p>
        ${configs.length ? `<fieldset><legend>${t("Channel.Blast")}</legend>
            <div class="form-group"><label>${t("Channel.Element")}</label><select name="element">${elementOptions}</select></div>
            <div class="form-group"><label>${t("Channel.DamageType")}</label><select name="damageType"></select></div>
            <div class="form-group"><label><input type="radio" name="reach" value="melee" checked> ${t("Channel.Melee")}</label>
            <label><input type="radio" name="reach" value="ranged"> ${t("Channel.Ranged")}</label></div>
            <p class="hint">${target ? t("Channel.Target", { name: esc(target.name) }) : t("Channel.NoTarget")}</p>
        </fieldset>` : ""}
    </div>`;
    const buttons = [];
    if (configs.length) {
        buttons.push({
            action: "blast",
            label: t("Channel.BlastButton"),
            icon: "fa-solid fa-meteor",
            default: true,
            callback: (_event, button) => {
                const form = button.form?.elements;
                return { kind: "blast", element: form?.element?.value, damageType: form?.damageType?.value, melee: (form?.reach?.value ?? "melee") === "melee" };
            },
        });
    }
    stances.forEach((s, i) => buttons.push({ action: `stance${i}`, label: s.name, icon: "fa-solid fa-person-rays", callback: () => ({ kind: "stance", uuid: s.uuid }) }));
    buttons.push({ action: "skip", label: t("Dialog.Skip"), callback: () => null });

    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return;
    const result = await DialogV2.wait({
        window: { title: t("Channel.Title"), icon: "fa-solid fa-hurricane" },
        content,
        buttons,
        rejectClose: false,
        modal: false,
        render: (event, dialog) => {
            const root = (dialog ?? event?.target)?.element;
            const element = root?.querySelector?.('select[name="element"]');
            const damage = root?.querySelector?.('select[name="damageType"]');
            if (!element || !damage) return;
            const fill = () => {
                const list = types[element.value] ?? [];
                damage.innerHTML = list.map((d) => `<option value="${esc(d.value)}" ${d.selected ? "selected" : ""}>${esc(game.i18n.localize(d.label))}</option>`).join("");
            };
            element.addEventListener("change", fill);
            fill();
        },
    }).catch(() => null);
    if (!result) return;

    if (result.kind === "stance") {
        await game.pf2e?.rollItemMacro?.(result.uuid);
        return;
    }
    if (result.kind === "blast" && Blast && result.element && result.damageType) {
        const blast = new Blast(actor);
        // Channel Elements' blast is always the 1-action version, whatever the sheet's toggle says
        Object.defineProperty(blast, "actionCost", { get: () => 1, configurable: true });
        try {
            await blast.attack({ element: result.element, damageType: result.damageType, melee: result.melee, mapIncreases: 0 });
        } catch (err) {
            warn("Could not make the blast", err);
            ui.notifications?.warn(t("Channel.Failed"));
        }
    }
}
