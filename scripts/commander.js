/**
 * Commander
 *
 * - Squad: the commander picks their squadmates (2 + Intelligence, plus a Commander's Companion) at daily
 *   preparations, or from the "Squad" button on their sheet. Who carries the banner is set there too.
 * - Banner: where it is (the commander, the companion it's affixed to, or where it was planted) and how far it
 *   reaches (30 feet; a 40-foot burst when planted; Battle-Tested Companion, Peerless Mascot Companion, Glorious
 *   Banner). Plant Banner's temporary Hit Points go to allies in the burst and come off when they start a turn outside
 *   it or the banner is picked up. A lost banner makes those benefiting from it Frightened 1.
 * - Tactics: the commander picks which squadmates to signal (those in reach) and who gets a Drilled Reactions extra
 *   reaction. Each squadmate's player is asked what they do (Strike with which weapon, Raise a Shield, Trip…), their
 *   reaction is spent, and the tactic's card shows the squad's answers. The tactic's effects and saves follow:
 *   effects on the squad, saves against the class DC on the card (when the tactic says who saves, they're found;
 *   otherwise the commander targets them), and the conditions, damage and healing that follow.
 * - Banner feats: Plant Banner, Defiant Banner, Rallying Banner, Quickening Banner, Pennant of Victory, Banner's
 *   Inspiration, Banner Twirl, Confusing Commands.
 * - Strike feats: Set-Up Strike, Guiding Shot (with Targeting Strike and Fortunate Blow), Unsteadying Strike;
 *   Shielded Recovery after Battle Medicine.
 */

import {
    MOD, warn, esc, isActiveGM, ctxOf, tokenOf, distanceBetween, roundKey, isEnemyOf, onAsk, onGM, askOwner, asGM,
    addCondition, conditionUuid, effectContext, addEffectFromUuid, applyRoll, splitAlter, damageRollClass, postNote, pickPoint,
} from "./core.js";
import { heal } from "./grave-more.js";
import * as More from "./commander-more.js";

const GEN = "nurochs-general-automations";
const REACT = "pf2e-shield-block-prompt";
const gen = () => game.modules.get(GEN)?.api ?? null;
const engine = () => gen()?.engine ?? globalThis.NurochEngine ?? null;
const reactApi = () => (game.modules.get(REACT)?.active ? game.modules.get(REACT)?.api ?? null : null);
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Commander.${key}`, data) : game.i18n.localize(`${MOD}.Commander.${key}`));
const sluggify = (s) => game.pf2e?.system?.sluggify?.(s ?? "") ?? String(s ?? "").toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const slugOf = (item) => item?.slug ?? item?.system?.slug ?? sluggify(item?.name);
const traitsOf = (item) => item?.system?.traits?.value ?? [];
const hasFeat = (actor, slug) => (actor?.itemTypes?.feat ?? []).some((f) => slugOf(f) === slug);
const fromUuidQuiet = (uuid) => {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
};
const actorOf = (uuid) => {
    const doc = fromUuidQuiet(uuid);
    return doc?.actor ?? (doc?.documentName === "Actor" ? doc : null);
};
const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return true;
    }
};
const on = (key) => setting("enabled") !== false && setting(key) !== false;

export const EFFECTS = {
    banner: "Compendium.pf2e.feat-effects.Item.Effect: Commander's Banner",
    plantBanner: "Compendium.pf2e.feat-effects.Item.Effect: Plant Banner",
    defiantBanner: "Compendium.pf2e.feat-effects.Item.Effect: Defiant Banner",
    pennant: "Compendium.pf2e.feat-effects.Item.Effect: Pennant of Victory",
    guidingShot: "Compendium.pf2e.feat-effects.Item.Effect: Guiding Shot",
    targetingStrike: "Compendium.pf2e.feat-effects.Item.Effect: Targeting Strike",
    fortunateBlow: "Compendium.pf2e.feat-effects.Item.Effect: Fortunate Blow",
    unsteadying: "Compendium.pf2e.feat-effects.Item.Effect: Unsteadying Strike",
    shieldedRecovery: "Compendium.pf2e.feat-effects.Item.Effect: Shielded Recovery",
    mountaineering: "Compendium.pf2e.feat-effects.Item.Effect: Mountaineering Training",
    naval: "Compendium.pf2e.feat-effects.Item.Effect: Naval Training",
    demoralizingCharge: "Compendium.pf2e.feat-effects.Item.Effect: Demoralizing Charge",
    mirroredWall: "Compendium.pf2e.feat-effects.Item.Effect: Mirrored Wall",
    biggerTheyAre: "Compendium.pf2e.feat-effects.Item.Effect: The Bigger They Are (Commander)",
    sanguine: "Compendium.pf2e.feat-effects.Item.Effect: Sanguine Revitalization",
};

/* -------------------------------------------- */
/*  Who's a commander, who's in the squad       */
/* -------------------------------------------- */

export function isCommander(actor) {
    if (!actor?.isOfType?.("character")) return false;
    if (actor.class && slugOf(actor.class) === "commander") return true;
    return (actor.items ?? []).some((i) => ["tactics", "commanders-banner", "commander-dedication"].includes(slugOf(i)));
}

export const isTactic = (item) => traitsOf(item).includes("tactic");

function stateOf(commander) {
    return commander?.getFlag?.(MOD, "commander") ?? {};
}

async function saveState(commander, patch) {
    const next = { ...stateOf(commander), ...patch };
    if (commander.isOwner) await commander.setFlag(MOD, "commander", next);
    else await asGM({ action: "cmdState", actor: commander.uuid, state: next });
    return next;
}
onGM("cmdState", async ({ actor, state }) => {
    const doc = await fromUuid(actor).catch(() => null);
    if (doc) await doc.setFlag(MOD, "commander", state);
    return true;
});

/** How many squadmates the commander can drill: 2 + Intelligence (a Commander's Companion is extra) */
export function squadSize(commander) {
    return Math.max(0, 2 + (commander?.system?.abilities?.int?.mod ?? 0));
}

/** The commander's squadmates (actors), not counting the commander */
export function squadOf(commander) {
    const state = stateOf(commander);
    return [...(state.squad ?? []), ...(state.companion ? [state.companion] : [])].map(actorOf).filter((a) => a && a !== commander);
}

export function isSquadmate(commander, actor) {
    return actor === commander || squadOf(commander).includes(actor);
}

/** Who could be in the squad: the party, then anything a player owns on the scene */
function candidatesFor(commander) {
    const out = new Map();
    for (const a of game.actors?.party?.members ?? []) if (a !== commander) out.set(a.uuid, a);
    for (const tok of canvas?.scene?.tokens ?? []) {
        const a = tok.actor;
        if (!a || a === commander || isEnemyOf(commander, a) || out.has(a.uuid)) continue;
        if (a.hasPlayerOwner || ["character", "familiar"].includes(a.type)) out.set(a.uuid, a);
    }
    for (const a of squadOf(commander)) out.set(a.uuid, a);
    return [...out.values()];
}

/** The squad picker: on the commander's owner's screen */
export async function pickSquad(commander) {
    if (!commander?.isOwner) return null;
    const state = stateOf(commander);
    const max = squadSize(commander);
    const companionFeat = hasFeat(commander, "commanders-companion");
    const candidates = candidatesFor(commander);
    const picked = new Set(state.squad ?? []);
    const rows = candidates
        .map((a) => `<label class="pnca-check"><input type="checkbox" name="squad" value="${esc(a.uuid)}"${picked.has(a.uuid) ? " checked" : ""}> <img src="${esc(a.prototypeToken?.texture?.src ?? a.img)}" alt=""> <span>${esc(a.name)}</span></label>`)
        .join("");
    const companionOptions = candidates.filter((a) => a.type !== "character")
        .map((a) => `<option value="${esc(a.uuid)}"${state.companion === a.uuid ? " selected" : ""}>${esc(a.name)}</option>`).join("");
    const bannerOptions = [`<option value="">${esc(t("Squad.BannerSelf"))}</option>`];
    if (companionFeat) bannerOptions.push(`<option value="companion"${state.bannerOn === "companion" ? " selected" : ""}>${esc(t("Squad.BannerCompanion"))}</option>`);
    const content = `<div class="pnca-squad">
<p>${esc(t("Squad.Intro", { max }))}</p>
<div class="pnca-checks">${rows || `<p class="nga-muted">${esc(t("Squad.NoOne"))}</p>`}</div>
${companionFeat ? `<div class="form-group"><label>${esc(t("Squad.Companion"))}</label><select name="companion"><option value="">${esc(t("Squad.None"))}</option>${companionOptions}</select></div>` : ""}
${companionFeat ? `<div class="form-group"><label>${esc(t("Squad.Banner"))}</label><select name="bannerOn">${bannerOptions.join("")}</select></div>` : ""}
</div>`;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const result = await DialogV2.wait({
        window: { title: t("Squad.Title", { name: commander.name }), icon: "fa-solid fa-flag" },
        content,
        buttons: [
            {
                action: "save",
                label: t("Squad.Save"),
                default: true,
                callback: (_event, button) => {
                    const form = button.form;
                    const squad = [...form.querySelectorAll('input[name="squad"]:checked')].map((i) => i.value);
                    return { squad, companion: form.querySelector('[name="companion"]')?.value || null, bannerOn: form.querySelector('[name="bannerOn"]')?.value || null };
                },
            },
            { action: "cancel", label: t("Squad.NotNow"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!result) return null;
    let squad = result.squad.filter((u) => u !== result.companion);
    if (squad.length > max) {
        ui.notifications?.warn(t("Squad.TooMany", { max }));
        squad = squad.slice(0, max);
    }
    await saveState(commander, { squad, companion: result.companion, bannerOn: result.bannerOn, drilledOn: game.time?.worldTime ?? 0 });
    const names = squadOf(commander).map((a) => a.name);
    await postNote(`<div class="nga-note-title">${esc(t("Squad.Posted", { name: commander.name }))}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(n)}</li>`).join("") || `<li>${esc(t("Squad.None"))}</li>`}</ul>`, { actor: commander });
    return squad;
}

/* -------------------------------------------- */
/*  The banner                                  */
/* -------------------------------------------- */

/** Is the banner up (its roll option isn't paused)? */
export function bannerActive(commander) {
    const options = commander?.rollOptions?.all ?? {};
    if ("commanders-banner" in options) return !!options["commanders-banner"];
    return (commander?.items ?? []).some((i) => slugOf(i) === "commanders-banner");
}

/** Where the banner is and how far it reaches: { token, point, scene, radius, planted } */
export function bannerOf(commander) {
    if (!commander) return null;
    const state = stateOf(commander);
    const glorious = hasFeat(commander, "glorious-banner");
    const companion = state.bannerOn === "companion" && state.companion ? actorOf(state.companion) : null;
    let radius = glorious ? 60 : 30;
    if (companion) {
        if (hasFeat(commander, "peerless-mascot-companion")) radius = glorious ? 100 : 60;
        else if (hasFeat(commander, "battle-tested-companion")) radius += 10;
    }
    if (state.planted?.scene) {
        // A planted banner: a burst 10 feet larger, centred on where it stands
        return { token: null, point: { x: state.planted.x, y: state.planted.y }, scene: state.planted.scene, radius: glorious ? 80 : radius + 10, planted: true };
    }
    const token = tokenOf(companion ?? commander);
    return token ? { token: token.document ?? token, point: null, scene: (token.document ?? token).parent?.id ?? null, radius, planted: false } : null;
}

function centerOf(doc) {
    const size = canvas?.grid?.size ?? doc?.parent?.grid?.size ?? 100;
    return { x: doc.x + ((doc.width ?? 1) * size) / 2, y: doc.y + ((doc.height ?? 1) * size) / 2 };
}

/** Feet from a point to the nearest edge of a token */
function feetFromPoint(point, doc) {
    const scene = doc?.parent;
    const size = canvas?.grid?.size ?? scene?.grid?.size ?? 100;
    const feet = scene?.grid?.distance ?? canvas?.grid?.distance ?? 5;
    const c = centerOf(doc);
    const half = ((doc.width ?? 1) * size) / 2;
    const dx = Math.max(0, Math.abs(point.x - c.x) - half);
    const dy = Math.max(0, Math.abs(point.y - c.y) - half);
    // PF2e diagonals: every second diagonal costs double, so about 1.5 per diagonal step
    const sx = Math.round(dx / size), sy = Math.round(dy / size);
    const diag = Math.min(sx, sy), straight = Math.max(sx, sy) - diag;
    return (straight + diag + Math.floor(diag / 2)) * feet;
}

/** Is this token within the banner's aura? */
export function inBanner(commander, tokenDoc) {
    const banner = bannerOf(commander);
    if (!banner || !tokenDoc || !bannerActive(commander)) return false;
    const doc = tokenDoc.document ?? tokenDoc;
    if (banner.scene && doc.parent?.id && banner.scene !== doc.parent.id) return false;
    if (banner.token) return banner.token === doc || distanceBetween(banner.token, doc) <= banner.radius;
    return feetFromPoint(banner.point, doc) <= banner.radius;
}

/** The commander and their allies on the scene within the banner's aura */
export function alliesInBanner(commander) {
    const scene = canvas?.scene;
    const out = [];
    for (const tok of scene?.tokens ?? []) {
        const a = tok.actor;
        if (!a || a.isOfType?.("hazard", "loot", "vehicle", "party")) continue;
        const ally = a === commander || (!isEnemyOf(commander, a) && (a.alliance ? a.alliance === commander.alliance : a.hasPlayerOwner));
        if (ally && inBanner(commander, tok)) out.push(tok);
    }
    return out;
}

export function enemiesInBanner(commander) {
    return (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && isEnemyOf(commander, tok.actor) && inBanner(commander, tok));
}

/** Plant Banner: the banner now stands where the commander is (or, with Claim the Field, at a point they pick) */
async function plantBanner(commander, token, message) {
    const state = stateOf(commander);
    if (state.planted) {
        // Used again next to it: picked back up
        await saveState(commander, { planted: null });
        await asGM({ action: "cmdPlantCleanup", commander: commander.uuid });
        await postNote(`<div class="nga-note-title">${esc(t("Banner.Retrieved", { name: commander.name }))}</div>`, { actor: commander });
        return;
    }
    let point = token ? centerOf(token.document ?? token) : null;
    if (hasFeat(commander, "claim-the-field")) {
        const chosen = await Promise.resolve(pickPoint({ origin: token?.document ?? token ?? null, hint: t("Banner.PickPoint") })).catch(() => null);
        if (chosen?.x !== undefined) point = { x: chosen.x, y: chosen.y };
    }
    if (!point) return;
    await saveState(commander, { planted: { scene: canvas?.scene?.id ?? null, x: point.x, y: point.y } });
    await asGM({ action: "cmdPlantGrant", commander: commander.uuid, message: message?.id ?? null });
}

const plantEffect = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.plantBanner);

onGM("cmdPlantGrant", async ({ commander }) => {
    const doc = await fromUuid(commander).catch(() => null);
    if (!doc) return 0;
    const commanderToken = tokenOf(doc);
    let count = 0;
    for (const tok of alliesInBanner(doc)) {
        if (plantEffect(tok.actor)) continue;
        const effect = await addEffectFromUuid(tok.actor, EFFECTS.plantBanner, { origin: doc, originToken: commanderToken?.document ?? commanderToken, token: tok }).catch((err) => warn("Plant Banner", err));
        if (effect) {
            await effect.setFlag(MOD, "plantBanner", doc.uuid).catch(() => {});
            count++;
        }
    }
    return count;
});

onGM("cmdPlantCleanup", async ({ commander }) => {
    for (const tok of canvas?.scene?.tokens ?? []) {
        const e = plantEffect(tok.actor);
        if (e && e.flags[MOD].plantBanner === commander) await e.delete().catch(() => {});
    }
    return true;
});

/** Start of a turn (GM): Plant Banner's temporary Hit Points only renew for those who start inside the burst */
export async function onStartTurn(combatant) {
    if (!isActiveGM() || !on("cmdBanner")) return;
    const actor = combatant?.actor;
    const effect = plantEffect(actor);
    if (!effect) return;
    const commander = actorOf(effect.flags[MOD].plantBanner);
    const token = combatant.token ?? tokenOf(actor);
    if (!commander || !stateOf(commander).planted || !inBanner(commander, token)) {
        await effect.delete().catch(() => {});
        if (actor.system?.attributes?.hp?.temp) await actor.update({ "system.attributes.hp.temp": 0 }).catch(() => {});
    }
}

/** The banner was lost or destroyed: those it was helping become Frightened 1 */
export async function bannerLost(commander) {
    if (!commander) return;
    const tokens = alliesInBanner(commander);
    await asGM({ action: "cmdBannerLost", commander: commander.uuid, tokens: tokens.map((tk) => tk.uuid) });
}
onGM("cmdBannerLost", async ({ commander, tokens }) => {
    const doc = await fromUuid(commander).catch(() => null);
    const names = [];
    for (const uuid of tokens ?? []) {
        const tok = fromUuidQuiet(uuid);
        if (!tok?.actor) continue;
        await tok.actor.increaseCondition?.("frightened", { value: 1 }).catch(() => {});
        names.push(tok.name);
    }
    if (doc) {
        const option = (doc.itemTypes?.feat ?? []).find((f) => slugOf(f) === "commanders-banner");
        if (option) await doc.toggleRollOption?.("all", "commanders-banner", option.id, false).catch(() => {});
        await doc.setFlag(MOD, "commander", { ...stateOf(doc), planted: null });
    }
    await postNote(`<div class="nga-note-title">${esc(t("Banner.Lost", { name: doc?.name ?? "" }))}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(t("Banner.LostLine", { name: n }))}</li>`).join("")}</ul>`, { actor: doc });
    return names.length;
});

/* -------------------------------------------- */
/*  Tactics                                     */
/* -------------------------------------------- */

/**
 * What each tactic asks of the squad.
 * n: how many squadmates (0 = all); aura: only those in the banner's aura; self: the commander takes part too;
 * target: the commander designates an enemy (their current target); steps: what a squadmate can do, with its cost;
 * effect: put on everyone signalled; save: who saves against the class DC and what each result does.
 */
export const TACTICS = {
    "alley-oop": { n: 1, aura: true, steps: [{ a: "interact", c: "free" }, { a: "catch", c: "reaction" }] },
    "bloody-guillotine": { n: 3, aura: true, target: true, steps: [{ a: "stride", c: "free" }, { a: "trip", c: "reaction" }, { a: "strike", c: "reaction" }], save: { stat: "fortitude", mode: "manual", traits: ["death", "incapacitation"], results: { failure: [{ dead: true }], criticalFailure: [{ dead: true }] } } },
    "buckle-cut-blitz": { n: 2, aura: true, steps: [{ a: "stride", c: "reaction" }], save: { stat: "reflex", mode: "manual", results: { failure: [{ slug: "clumsy", value: 1, rounds: 1 }], criticalFailure: [{ slug: "clumsy", value: 2, rounds: 1 }] } } },
    "coordinating-maneuvers": { n: 1, aura: true, steps: [{ a: "step", c: "free" }, { a: "reposition", c: "reaction" }] },
    "corpse-crenellation": { n: 2, aura: true, target: true, steps: [{ a: "stride", c: "part" }, { a: "strike", c: "reaction" }, { a: "cast", c: "reaction" }] },
    "cry-havoc": { n: 0, aura: true, target: true, steps: [{ a: "stride", c: "reaction" }], save: { stat: "fortitude", basic: true, mode: "manual", damage: "cryHavoc", results: { criticalFailure: [{ slug: "deafened", rounds: 1 }] } } },
    "defensive-retreat": { n: 0, aura: true, steps: [{ a: "step", c: "free", times: 3 }] },
    "demoralizing-charge": { n: 2, aura: true, steps: [{ a: "stride", c: "free" }, { a: "strike", c: "reaction" }], save: { stat: "will", mode: "onHit", penaltyEffect: "demoralizingCharge", results: { failure: [{ slug: "frightened", value: 1 }], criticalFailure: [{ slug: "frightened", value: 2 }] } } },
    "double-team": { n: 2, aura: false, steps: [{ a: "shove", c: "free" }, { a: "reposition", c: "free" }, { a: "melee", c: "reaction" }] },
    "end-it": { n: 0, aura: true, self: true, steps: [{ a: "step", c: "free" }], save: { stat: "will", mode: "near10", results: { failure: [{ slug: "fleeing", rounds: 1 }], criticalFailure: [{ slug: "fleeing", rounds: 1 }, { slug: "frightened", value: 2 }] } } },
    "executioners-volley": { n: 0, aura: true, self: true, target: true, combine: true, steps: [{ a: "ranged", c: "reaction" }, { a: "cast", c: "reaction" }], save: { stat: "will", mode: "manual", results: { failure: [{ slug: "frightened", value: 2 }], criticalFailure: [{ slug: "frightened", value: 2 }] } } },
    "for-talmandor-for-freedom": { n: 0, aura: true, self: true, steps: [], note: "Counteract", after: "talmandor" },
    "gather-to-me": { n: 0, aura: false, steps: [{ a: "stride", c: "reaction" }] },
    "insta-ballista": { n: 0, aura: true, steps: [{ a: "stride", c: "free" }], note: "Ballista", after: "ballista" },
    "mirrored-wall": { n: 0, aura: false, steps: [{ a: "raise-shield", c: "reaction" }, { a: "cast-shield", c: "reaction" }], target: true, save: { stat: "fortitude", mode: "manual", penaltyEffect: "mirroredWall", results: { failure: [{ slug: "blinded", rounds: 1 }], criticalFailure: [{ slug: "blinded", rounds: 1 }, { slug: "dazzled", rounds: 4 }] } } },
    "mountaineering-training": { n: 0, aura: false, self: true, steps: [], effect: "mountaineering" },
    "naval-training": { n: 0, aura: false, self: true, steps: [], effect: "naval" },
    "passage-of-lines": { n: 0, aura: true, steps: [{ a: "swap", c: "free" }] },
    "pincer-attack": { n: 0, aura: false, steps: [{ a: "step", c: "reaction" }], after: "pincer" },
    "piranha-assault": { n: 0, aura: false, target: true, steps: [], after: "piranha" },
    "pop-drop-and-lock": { n: 3, aura: true, target: true, steps: [{ a: "strike", c: "reaction" }, { a: "trip", c: "reaction" }, { a: "grapple", c: "reaction" }] },
    "protective-screen": { n: 1, aura: false, steps: [{ a: "stride", c: "reaction" }], note: "Screen", after: "screen" },
    "ready-aim-fire": { n: 3, aura: true, target: true, steps: [{ a: "reload", c: "free" }, { a: "ranged", c: "reaction" }, { a: "cast", c: "reaction" }] },
    "reload": { n: 0, aura: false, steps: [{ a: "reload", c: "reaction" }] },
    "roaring-charge": { n: 0, aura: true, steps: [{ a: "stride", c: "reaction", times: 2 }], save: { stat: "will", mode: "near10", traits: ["incapacitation"], results: { success: [{ slug: "frightened", value: 1 }], failure: [{ slug: "frightened", value: 2 }], criticalFailure: [{ slug: "frightened", value: 3 }, { slug: "fleeing", rounds: 1 }] } } },
    "sanguine-revitalization": { n: 0, aura: true, target: true, steps: [{ a: "stride", c: "free" }, { a: "melee", c: "reaction" }], save: { stat: "fortitude", mode: "onHit", penaltyEffect: "sanguine", penaltyPerHit: true, results: { failure: [{ bleed: 10 }], criticalFailure: [{ bleed: 10 }] }, then: "sanguineHeal" } },
    "seek-and-destroy": { n: 2, aura: true, steps: [{ a: "seek", c: "free" }], thenSteps: [{ a: "point-out", c: "reaction" }, { a: "stride", c: "reaction" }, { a: "strike", c: "reaction" }] },
    "shadows-in-the-moonlight": { n: 0, aura: true, self: true, steps: [{ a: "hide", c: "free" }, { a: "sneak", c: "free" }] },
    "shields-up": { n: 0, aura: true, steps: [{ a: "raise-shield", c: "reaction" }, { a: "cast-shield", c: "reaction" }] },
    "slip-and-sizzle": { n: 2, aura: true, steps: [{ a: "trip", c: "reaction" }, { a: "cast", c: "reaction" }] },
    "strike-hard": { n: 1, aura: true, steps: [{ a: "strike", c: "reaction" }] },
    "stupefying-raid": { n: 2, aura: true, steps: [{ a: "stride", c: "reaction" }], save: { stat: "will", mode: "manual", results: { failure: [{ slug: "stupefied", value: 1, rounds: 1 }], criticalFailure: [{ slug: "stupefied", value: 2, rounds: 1 }] } } },
    "tactical-takedown": { n: 2, aura: true, steps: [{ a: "stride", c: "reaction" }], save: { stat: "reflex", mode: "bothAdjacent", results: { failure: [{ slug: "prone" }], criticalFailure: [{ slug: "prone" }] } } },
    "take-the-high-ground": { n: 1, aura: true, steps: [{ a: "stride", c: "free" }, { a: "leap", c: "reaction" }] },
    "the-bigger-they-are": { n: 0, aura: true, steps: [{ a: "reposition", c: "free" }, { a: "shove", c: "free" }, { a: "trip", c: "free" }, { a: "assist", c: "reaction" }], after: "bigger" },
    "valkyries-charge": { n: 0, aura: true, steps: [{ a: "stride", c: "free", times: 2 }, { a: "melee", c: "reaction" }], before: "valkyrie" },
    "wait-for-it": { n: 2, aura: true, steps: [], after: "waitForIt" },
};

/** A tactic the table doesn't know (a newer book): read who it signals and what they can do from its text */
export function tacticFromText(item) {
    const text = String(item?.system?.description?.value ?? "").replace(/<[^>]+>/g, " ").replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@UUID\[[^\]]*?([^.\]]+)\]/g, "$1");
    const words = { one: 1, a: 1, two: 2, three: 3, four: 4 };
    let n = 0;
    const m = text.match(/signal (?:up to )?(one|a|two|three|four) squadmates?/i);
    if (m) n = words[m[1].toLowerCase()] ?? 0;
    const aura = /(?:within|in) (?:the aura of )?your (?:commander's )?banner(?:'s aura)?/i.test(text);
    const steps = [];
    const add = (a, re) => {
        const hit = text.match(re);
        if (!hit) return;
        const after = text.slice(hit.index, hit.index + 120);
        steps.push({ a, c: /as a free action/i.test(after) ? "free" : "reaction" });
    };
    add("stride", /\bStride\b/);
    add("step", /\bStep\b/);
    add("strike", /\bStrike\b/);
    add("raise-shield", /Raise a Shield/i);
    add("trip", /\bTrip\b/);
    add("shove", /\bShove\b/);
    add("reposition", /\bReposition\b/);
    add("grapple", /\bGrapple\b/);
    add("reload", /reload/i);
    return { n, aura, steps, generic: true };
}

export function tacticSpec(item) {
    return TACTICS[slugOf(item)] ?? tacticFromText(item);
}

/** How many extra reactions Drilled Reactions gives this round */
function drilledCount(commander) {
    if (!(commander.items ?? []).some((i) => slugOf(i) === "drilled-reactions")) return 0;
    if (hasFeat(commander, "practiced-reflexes")) return 4;
    if (hasFeat(commander, "drilled-reflexes")) return 2;
    return 1;
}

function drilledUsedThisRound(commander) {
    const key = roundKey();
    return !!key && stateOf(commander).drilledRound === key;
}

function reactionLeft(actor) {
    const api = reactApi();
    if (!api?.isReactionAvailable) return true;
    try {
        return !!api.isReactionAvailable(actor, "general");
    } catch {
        return true;
    }
}

/** Preparing the card (the commander's client, before it's posted): General Automations doesn't ask for saves */
export function onPreCreate(message) {
    // Damage for an attack that Defensive Swap or Standard-Bearer's Sacrifice moved to someone else
    if (ctxOf(message)?.type === "damage-roll" && message.actor) {
        const recent = (game.messages?.contents ?? []).slice(-15).reverse().find((m) => ctxOf(m)?.type === "attack-roll" && m.actor === message.actor);
        const moved = recent?.flags?.[MOD]?.retarget;
        if (moved?.to && Date.now() - (moved.at ?? 0) < 5 * 60_000) message.updateSource({ [`flags.${GEN}.rowTargets`]: [moved.to] });
        return;
    }
    if (!on("cmdTactics")) return;
    const item = message.item;
    if (!item || !isCommander(item.actor ?? message.actor)) return;
    const slug = slugOf(item);
    if ((isTactic(item) && TACTICS[slug]?.save) || slug === "confusing-commands") {
        message.updateSource({ [`flags.${GEN}.saveRequests`]: [] });
    }
}

/** The commander's client: a tactic was used. Pick who's signalled, then the GM runs it */
async function signalTactic(message) {
    const item = message.item;
    const commander = message.actor ?? item?.actor;
    if (!commander?.isOwner) return;
    const spec = tacticSpec(item);
    if (!(await More.confirmUnprepared(commander, item))) return;
    let squad = More.squadForTactic(commander, slugOf(item), squadOf(commander));
    if (!squad.length && !spec.self) {
        squad = (await pickSquad(commander)) ? squadOf(commander) : [];
        if (!squad.length) return;
    }
    const commanderToken = message.token ?? tokenOf(commander);
    const target = [...(game.user.targets ?? [])].map((tk) => tk.document).find((d) => d?.actor && isEnemyOf(commander, d.actor)) ?? null;
    const rows = squad.map((a) => {
        const tok = tokenOf(a);
        const doc = tok?.document ?? tok;
        const reach = !spec.aura || (doc && inBanner(commander, doc));
        return { actor: a, token: doc, reach: !!doc && reach };
    });
    const available = rows.filter((r) => r.reach);
    const max = spec.n || available.length;
    const extra = drilledUsedThisRound(commander) ? 0 : drilledCount(commander);
    let picked = available.slice(0, max);
    let extraFor = [];
    if (available.length && (available.length > max || extra) && setting("cmdSignalDialog") !== false) {
        const choice = await signalDialog({ item, rows, max, extra, picked });
        if (!choice) return;
        picked = available.filter((r) => choice.signal.includes(r.actor.uuid));
        extraFor = choice.extra.filter((u) => picked.some((r) => r.actor.uuid === u)).slice(0, extra);
    }
    const signalled = picked.map((r) => ({ actor: r.actor.uuid, token: r.token?.uuid ?? null }));
    if (spec.self && commanderToken) signalled.unshift({ actor: commander.uuid, token: (commanderToken.document ?? commanderToken).uuid, self: true });
    if (extraFor.length) await saveState(commander, { drilledRound: roundKey() });
    const outside = rows.filter((r) => !r.reach).map((r) => r.actor.name);
    await message.update({
        [`flags.${MOD}.tactic`]: {
            slug: slugOf(item),
            commander: commander.uuid,
            commanderToken: commanderToken ? (commanderToken.document ?? commanderToken).uuid : null,
            target: target?.uuid ?? null,
            signalled,
            extra: extraFor,
            outside,
            responses: {},
            round: roundKey(),
            at: Date.now(),
        },
    });
}

async function signalDialog({ item, rows, max, extra, picked }) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return { signal: picked.map((r) => r.actor.uuid), extra: [] };
    const pickedSet = new Set(picked.map((r) => r.actor.uuid));
    const list = rows.map((r) => {
        const out = !r.reach;
        return `<li class="pnca-signal-row${out ? " pnca-out" : ""}">
<img src="${esc(r.token?.texture?.src ?? r.actor.img)}" alt="">
<span class="pnca-signal-name">${esc(r.actor.name)}${out ? `<span class="nga-muted">${esc(r.token ? t("Signal.Outside") : t("Signal.NotHere"))}</span>` : !reactionLeft(r.actor) ? `<span class="nga-muted">${esc(t("Signal.NoReaction"))}</span>` : ""}</span>
<label class="pnca-signal-box" data-tooltip="${esc(t("Signal.SignalHint"))}"><input type="checkbox" name="signal" value="${esc(r.actor.uuid)}"${pickedSet.has(r.actor.uuid) ? " checked" : ""}${out ? " disabled" : ""}> ${esc(t("Signal.Signal"))}</label>
${extra ? `<label class="pnca-signal-box" data-tooltip="${esc(t("Signal.ExtraHint"))}"><input type="checkbox" name="extra" value="${esc(r.actor.uuid)}"${out ? " disabled" : ""}> ${esc(t("Signal.Extra"))}</label>` : ""}
</li>`;
    }).join("");
    const intro = [max >= rows.filter((r) => r.reach).length ? t("Signal.All") : max === 1 ? t("Signal.One") : t("Signal.UpTo", { n: max })];
    if (extra) intro.push(extra === 1 ? t("Signal.ExtraOne") : t("Signal.ExtraIntro", { n: extra }));
    return DialogV2.wait({
        window: { title: t("Signal.Title", { name: item.name }), icon: "fa-solid fa-flag" },
        content: `<p>${esc(intro.join(" "))}</p><ul class="pnca-signal">${list}</ul>`,
        buttons: [
            {
                action: "go",
                label: t("Signal.Go"),
                default: true,
                callback: (_event, button) => {
                    const form = button.form;
                    const signal = [...form.querySelectorAll('input[name="signal"]:checked')].map((i) => i.value).slice(0, max);
                    const extraPicked = [...form.querySelectorAll('input[name="extra"]:checked')].map((i) => i.value);
                    return { signal, extra: extraPicked };
                },
            },
            { action: "cancel", label: t("Signal.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
}

/* ---------- What a squadmate is asked ---------- */

const ACTION_LABELS = {
    strike: "Strike", melee: "MeleeStrike", ranged: "RangedStrike", stride: "Stride", step: "Step", "raise-shield": "RaiseShield",
    "cast-shield": "CastShield", reload: "Reload", trip: "Trip", shove: "Shove", reposition: "Reposition", grapple: "Grapple",
    seek: "Seek", hide: "Hide", sneak: "Sneak", leap: "Leap", "point-out": "PointOut", swap: "Swap", interact: "Toss",
    catch: "Catch", cast: "Cast", assist: "Assist",
};
const SYSTEM_ACTIONS = { trip: "trip", shove: "shove", reposition: "reposition", grapple: "grapple", seek: "seek", hide: "hide", sneak: "sneak", "point-out": "point-out", leap: "leap" };

function strikesOf(actor, kind) {
    const all = (actor?.system?.actions ?? []).filter((a) => a.type === "strike" && a.ready !== false && a.variants?.length);
    if (kind === "melee") return all.filter((a) => !a.item?.isRanged && !a.options?.includes?.("ranged"));
    if (kind === "ranged") return all.filter((a) => a.item?.isRanged || a.item?.isThrown);
    return all;
}

/** The buttons and lines for a set of steps a squadmate can take */
function stepButtons(steps, { actor, token, canReact }) {
    const buttons = [];
    const lines = [];
    for (const step of steps ?? []) {
        const label = t(`Act.${ACTION_LABELS[step.a] ?? "Respond"}`);
        const cost = step.c === "free" ? t("Cost.Free") : step.c === "part" ? t("Cost.Part") : t("Cost.Reaction");
        lines.push(`<li>${esc(label)}${step.times ? ` ×${step.times}` : ""} <span class="nga-muted">(${esc(cost)})</span></li>`);
        if (step.c === "reaction" && !canReact) continue;
        if (["strike", "melee", "ranged"].includes(step.a)) {
            for (const s of strikesOf(actor, step.a).slice(0, 4)) {
                buttons.push({ action: `strike:${s.item?.id ?? s.slug}`, label: t("Prompt.StrikeWith", { weapon: s.label ?? s.item?.name ?? "" }), icon: "fa-solid fa-sword", callback: () => ({ kind: "strike", id: s.item?.id ?? null, slug: s.slug, label: t("Prompt.StrikeWith", { weapon: s.label ?? s.item?.name ?? "" }), cost: step.c }) });
            }
        } else if (step.a === "raise-shield") {
            if (actor.heldShield || actor.attributes?.shield?.itemId) buttons.push({ action: "raise-shield", label, icon: "fa-solid fa-shield", callback: () => ({ kind: "raise-shield", label, cost: step.c }) });
        } else if (step.a === "swap" && More.swapPartners(token, actor).length) {
            for (const p of More.swapPartners(token, actor).slice(0, 6)) {
                buttons.push({ action: `swap:${p.id}`, label: t("Prompt.SwapWith", { name: p.name }), icon: "fa-solid fa-arrow-right-arrow-left", callback: () => ({ kind: "swap", with: p.uuid, label: t("Prompt.Swapped", { name: p.name }), cost: step.c }) });
            }
        } else if (SYSTEM_ACTIONS[step.a]) {
            buttons.push({ action: step.a, label, callback: () => ({ kind: "system", slug: SYSTEM_ACTIONS[step.a], label, cost: step.c }) });
        } else if (!buttons.some((b) => b.action === "done")) {
            buttons.push({ action: "done", label: t("Prompt.Done", { what: label }), callback: () => ({ kind: "done", label, cost: step.c }) });
        }
    }
    return { buttons, lines };
}

/** Carry out what the squadmate picked */
async function actOn(answer, actor, token, target) {
    if (target?.object && !["done", "swap"].includes(answer.kind)) {
        try {
            target.object.setTarget(true, { releaseOthers: true, groupSelection: false });
        } catch {
            /* the map isn't open */
        }
    }
    try {
        if (answer.kind === "strike") {
            const strike = (actor.system?.actions ?? []).find((a) => a.type === "strike" && ((answer.id && a.item?.id === answer.id) || a.slug === answer.slug));
            await strike?.variants?.[0]?.roll?.({ event: new MouseEvent("click") });
        } else if (answer.kind === "raise-shield") {
            await (game.pf2e?.actions?.raiseAShield?.({ actors: [actor] }) ?? game.pf2e?.actions?.get?.("raise-a-shield")?.use?.({ actors: [actor] }));
        } else if (answer.kind === "swap") {
            await asGM({ action: "cmdSwap", a: token?.uuid, b: answer.with });
        } else if (answer.kind === "system") {
            const action = game.pf2e?.actions?.get?.(answer.slug);
            if (action?.use) await action.use({ actors: [actor] });
            else await game.pf2e?.actions?.[answer.slug.replace(/-(\w)/g, (_m, c) => c.toUpperCase())]?.({ actors: [actor] });
        }
    } catch (err) {
        warn("Tactic response", err);
    }
}

/** On the squadmate's owner's screen: what do you do? Resolves to { action, label, cost } or { declined: true } */
onAsk("cmdTactic", async (data) => {
    const actor = actorOf(data.actor);
    const token = fromUuidQuiet(data.token);
    const commander = actorOf(data.commander);
    if (!actor) return null;
    const spec = TACTICS[data.slug] ?? { steps: data.steps ?? [] };
    const hasExtra = !!data.extra;
    const canReact = hasExtra || reactionLeft(actor);
    const target = fromUuidQuiet(data.target);
    const targetName = target ? (target.playersCanSeeName === false && !game.user.isGM ? t("Prompt.Unknown") : target.name) : null;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const ask = async (steps, intro) => {
        const { buttons, lines } = stepButtons(steps, { actor, token, canReact });
        if (!steps?.length) buttons.push({ action: "done", label: t("Prompt.Ok"), callback: () => ({ kind: "done", label: t("Prompt.Ok"), cost: "none" }) });
        buttons.push({ action: "no", label: t("Prompt.No"), callback: () => ({ declined: true }) });
        const notes = [];
        if (targetName) notes.push(t("Prompt.Target", { name: targetName }));
        if (hasExtra) notes.push(t("Prompt.Extra"));
        else if (!canReact && (steps ?? []).some((s) => s.c === "reaction")) notes.push(t("Prompt.NoReaction"));
        const content = `<p><strong>${esc(intro)}</strong></p>
${lines.length ? `<ul class="nga-lines">${lines.join("")}</ul>` : ""}
${notes.length ? `<p class="nga-muted">${esc(notes.join(" "))}</p>` : ""}`;
        return DialogV2?.wait({
            window: { title: t("Prompt.Title", { tactic: data.tactic, name: token?.name ?? actor.name }), icon: "fa-solid fa-flag" },
            classes: ["pnca-prompt"],
            content,
            buttons: buttons.map((b, i) => ({ ...b, default: i === 0 })),
            rejectClose: false,
            modal: false,
        }).catch(() => null);
    };
    const answer = await ask(spec.steps, t("Prompt.Signals", { commander: commander?.name ?? "", tactic: data.tactic }));
    if (!answer || answer.declined) return { declined: true };
    await actOn(answer, actor, token, target);
    // A second step (Seek and Destroy: Seek, then a reaction)
    if (spec.thenSteps?.length && answer.kind !== "done") {
        const then = await ask(spec.thenSteps, t("Prompt.Then"));
        if (then && !then.declined) {
            await actOn(then, actor, token, target);
            const cost = [answer.cost, then.cost].includes("reaction") ? "reaction" : then.cost;
            return { label: `${answer.label}, ${then.label}`, cost, kind: then.kind };
        }
    }
    return { label: answer.label, cost: answer.cost, kind: answer.kind };
});

/** The GM: run a tactic once the commander has signalled the squad */
async function runTactic(message) {
    const data = message.flags?.[MOD]?.tactic;
    if (!data || data.started || !isActiveGM()) return;
    await message.update({ [`flags.${MOD}.tactic.started`]: true });
    const item = message.item;
    const commander = actorOf(data.commander);
    const spec = TACTICS[data.slug] ?? tacticSpec(item);
    // Effects everyone signalled gets
    if (spec.effect && EFFECTS[spec.effect]) {
        const commanderToken = fromUuidQuiet(data.commanderToken);
        for (const s of data.signalled) {
            const a = actorOf(s.actor);
            if (a) await addEffectFromUuid(a, EFFECTS[spec.effect], { origin: commander, originToken: commanderToken, item, token: fromUuidQuiet(s.token) }).catch((err) => warn("Tactic effect", err));
        }
    }
    if (spec.before === "valkyrie") await valkyrie(message, data, commander);
    if (spec.combine) {
        for (const s of data.signalled) {
            const a = actorOf(s.actor);
            if (a) gen()?.classes?.hold?.(a, item);
        }
    }
    // Ask each squadmate (at once; the answers come in as they're given)
    const extra = new Set(data.extra ?? []);
    const askable = data.signalled.filter((s) => (spec.steps ?? []).length && !(s.self && !(spec.steps ?? []).some((st) => ["strike", "ranged", "melee"].includes(st.a))));
    if (!askable.length) {
        await afterResponses(message);
        return;
    }
    await Promise.all(askable.map(async (s) => {
        const a = actorOf(s.actor);
        if (!a) return;
        const answer = await askOwner(a, {
            kind: "cmdTactic", actor: a.uuid, token: s.token, commander: data.commander, slug: data.slug, tactic: item?.name ?? "",
            target: data.target, extra: extra.has(s.actor), steps: spec.generic ? spec.steps : undefined,
        }, 180_000).catch(() => null);
        const response = answer?.declined || !answer ? { declined: true, at: Date.now() } : { label: answer.label, kind: answer.kind, cost: answer.cost, at: Date.now() };
        if (!response.declined && answer.cost === "reaction") {
            if (extra.has(s.actor)) response.extraUsed = true;
            else await Promise.resolve(reactApi()?.markReactionUsed?.(a, "general", item?.name ?? "")).catch(() => {});
        }
        const live = game.messages.get(message.id) ?? message;
        await live.update({ [`flags.${MOD}.tactic.responses.${a.id}`]: response });
    }));
    await afterResponses(game.messages.get(message.id) ?? message);
}

function waitingFor(data) {
    const responses = data.responses ?? {};
    return data.signalled.filter((s) => {
        const a = actorOf(s.actor);
        return a && !responses[a.id] && !s.self;
    });
}

/** Everyone has answered: what the tactic does next */
async function afterResponses(message) {
    const data = message.flags?.[MOD]?.tactic;
    if (!data || data.finished) return;
    await message.update({ [`flags.${MOD}.tactic.finished`]: true });
    const spec = TACTICS[data.slug] ?? {};
    const commander = actorOf(data.commander);
    const responders = respondersOf(data);
    if (spec.after === "pincer") await pincer(message, data, commander, responders);
    if (spec.after === "piranha") await piranha(message, data, commander);
    if (spec.after === "waitForIt") await waitForIt(message, data, commander);
    if (spec.after === "bigger") await bigger(message, data, commander, responders);
    if (spec.after === "ballista") await More.ballista(message, data, commander, responders).catch((err) => warn("Insta-Ballista", err));
    if (spec.after === "screen") await More.screen(message, data, commander, responders).catch((err) => warn("Protective Screen", err));
    if (spec.after === "talmandor") await More.talmandor(message, data, commander).catch((err) => warn("For Talmandor!", err));
    const mode = spec.save?.mode;
    if (mode === "near10") {
        const targets = enemiesNear(commander, responders.map((r) => r.token).filter(Boolean), 10);
        if (targets.length) await startSaves(message, targets);
    } else if (mode === "bothAdjacent") {
        const tokens = responders.map((r) => r.token).filter(Boolean);
        if (tokens.length >= 2) {
            const designated = fromUuidQuiet(data.target);
            const candidates = designated ? [designated] : enemiesNear(commander, [tokens[0]], 5);
            const target = candidates.find((e) => tokens.every((tk) => distanceBetween(tk, e) <= 5));
            if (target) await startSaves(message, [target]);
        }
    }
    // onHit waits for the Strikes; manual waits for the button
}

function respondersOf(data) {
    const out = [];
    for (const s of data.signalled) {
        const a = actorOf(s.actor);
        const r = a ? data.responses?.[a.id] : null;
        if (s.self || (r && !r.declined)) out.push({ actor: a, token: fromUuidQuiet(s.token) ?? tokenOf(a)?.document, response: r });
    }
    return out;
}

function enemiesNear(commander, tokens, feet) {
    const out = [];
    for (const tok of canvas?.scene?.tokens ?? []) {
        if (!tok.actor || !isEnemyOf(commander, tok.actor)) continue;
        if (tokens.some((s) => distanceBetween(s, tok) <= feet)) out.push(tok);
    }
    return out;
}

/** A Strike from a squadmate who answered a tactic (the GM sees every attack roll) */
export async function onAttackRoll(message) {
    if (!isActiveGM()) return;
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll") return;
    const attacker = message.actor;
    const target = ctx.target?.token ? fromUuidQuiet(ctx.target.token) : null;
    // Tactics waiting on Strikes
    for (const tactic of recentTactics()) {
        const data = tactic.flags[MOD].tactic;
        const spec = TACTICS[data.slug];
        if (spec?.save?.mode !== "onHit" || data.savesStarted) continue;
        if (!data.signalled.some((s) => actorOf(s.actor) === attacker)) continue;
        const hits = { ...(data.hits ?? {}) };
        hits[attacker.id] = { outcome: ctx.outcome ?? null, target: target?.uuid ?? null };
        await tactic.update({ [`flags.${MOD}.tactic.hits`]: hits });
        const live = game.messages.get(tactic.id);
        const ld = live.flags[MOD].tactic;
        // Everyone who answered has attacked (a squadmate who doesn't Strike: the card's button starts the saves)
        const strikers = respondersOf(ld).filter((r) => r.actor && !r.response?.declined);
        if (waitingFor(ld).length || Object.keys(hits).length < strikers.length) continue;
        await onHitSaves(live, ld, spec);
    }
}

function recentTactics() {
    return (game.messages?.contents ?? []).slice(-30).filter((m) => m.flags?.[MOD]?.tactic && Date.now() - (m.flags[MOD].tactic.at ?? 0) < 5 * 60_000);
}

async function onHitSaves(message, data, spec) {
    const byTarget = new Map();
    for (const h of Object.values(data.hits ?? {})) {
        if (!h.target) continue;
        const list = byTarget.get(h.target) ?? [];
        list.push(h.outcome);
        byTarget.set(h.target, list);
    }
    const targets = [];
    const penalties = {};
    for (const [uuid, outcomes] of byTarget) {
        const hits = outcomes.filter((o) => o === "success" || o === "criticalSuccess");
        if (!hits.length) continue;
        targets.push(fromUuidQuiet(uuid));
        let penalty = 0;
        if (spec.save.penaltyPerHit) penalty = Math.min(4, hits.length);
        else if (outcomes.length >= 2) penalty = hits.length >= 2 ? (outcomes.includes("criticalSuccess") ? 3 : 2) : 1;
        if (penalty) penalties[uuid] = penalty;
    }
    if (targets.filter(Boolean).length) await startSaves(message, targets.filter(Boolean), penalties);
    else if (spec.save.then === "sanguineHeal") await sanguineHeal(message, data);
}

/* ---------- Saves on the tactic's card ---------- */

function classDC(commander, item) {
    try {
        return commander?.getStatistic?.("commander", { item })?.dc?.value ?? commander?.getStatistic?.("class", { item })?.dc?.value ?? commander?.classDC?.dc?.value ?? commander?.system?.attributes?.classDC?.value ?? null;
    } catch {
        return commander?.system?.attributes?.classDC?.value ?? null;
    }
}

/** Ask the targets for the tactic's save on its own card (General Automations' save list) */
export async function startSaves(message, tokens, penalties = {}) {
    const data = message.flags?.[MOD]?.tactic ?? message.flags?.[MOD]?.bannerSave;
    const spec = message.flags?.[MOD]?.tactic ? TACTICS[data.slug] : BANNER_SAVES[data.slug];
    if (!spec?.save || !tokens.length) return;
    const commander = actorOf(data.commander);
    const dc = classDC(commander, message.item);
    if (!Number.isFinite(dc)) return;
    // A circumstance penalty to this save (Demoralizing Charge, Mirrored Wall, Sanguine Revitalization)
    if (spec.save.penaltyEffect) {
        for (const tok of tokens) {
            const value = penalties[tok.uuid] ?? 0;
            if (value > 0) await penaltyEffect(tok.actor, EFFECTS[spec.save.penaltyEffect], -value, commander, message.item);
        }
    }
    const key = message.flags?.[MOD]?.tactic ? "tactic" : "bannerSave";
    await message.update({
        [`flags.${GEN}.saveRequests`]: [{ statistic: spec.save.stat, basic: !!spec.save.basic, dc, itemUuid: message.item?.uuid ?? null }],
        [`flags.${GEN}.targets`]: tokens.map((tk) => tk.uuid),
        [`flags.${MOD}.${key}.savesStarted`]: true,
    });
}

async function penaltyEffect(actor, uuid, value, origin, item) {
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc || !actor) return;
    const source = doc.toObject();
    const choice = (source.system.rules ?? []).find((r) => r.key === "ChoiceSet");
    if (choice?.flag) foundry.utils.setProperty(source, `flags.system.rulesSelections.${choice.flag}`, value);
    source.system.context = effectContext(origin, tokenOf(origin)?.document, item, actor, tokenOf(actor)?.document);
    foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
    await actor.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Penalty", err));
}

/** The GM: when every target has its save, the results are applied (once) */
export async function onUpdateGM(message, changes) {
    if (!isActiveGM()) return;
    const tactic = message.flags?.[MOD]?.tactic;
    if (tactic?.signalled && !tactic.started) {
        if (on("cmdTactics")) runTactic(message).catch((err) => warn("Tactic", err));
        return;
    }
    const data = tactic ?? message.flags?.[MOD]?.bannerSave;
    if (!data?.savesStarted || data.savesDone) return;
    const savesChanged = changes?.flags?.[GEN]?.saves || changes?.flags?.[MOD]?.saves || changes?.flags?.["pf2e-spell-auto-apply"]?.saves || changes?.flags?.["pf2e-toolbelt"];
    if (!savesChanged && !changes?.flags?.[MOD]?.[tactic ? "tactic" : "bannerSave"]) return;
    const eng = engine();
    const tokens = (message.flags?.[GEN]?.targets ?? []).map(fromUuidQuiet).filter(Boolean);
    const saves = tokens.map((tok) => ({ tok, save: eng?.saveFor?.(message, tok) ?? null }));
    if (!saves.length || saves.some((s) => !(s.save?.outcome ?? s.save?.success))) return;
    await message.update({ [`flags.${MOD}.${tactic ? "tactic" : "bannerSave"}.savesDone`]: true });
    await applySaveResults(message, data, saves);
}

async function applySaveResults(message, data, saves) {
    const spec = message.flags?.[MOD]?.tactic ? TACTICS[data.slug] : BANNER_SAVES[data.slug];
    const commander = actorOf(data.commander);
    const commanderToken = tokenOf(commander);
    const item = message.item;
    const lines = [];
    const killed = [];
    let damage = null;
    if (spec.save.damage === "cryHavoc") {
        const participants = respondersOf(data).filter((r) => !r.actor || r.actor !== commander).length;
        const sets = 1 + participants;
        const DamageRoll = damageRollClass();
        if (DamageRoll) {
            damage = await new DamageRoll(`{${2 * sets}d6[bludgeoning],${2 * sets}d6[sonic]}`, {}).evaluate();
            await damage.toMessage({ speaker: ChatMessage.getSpeaker({ actor: commander }), flavor: `<strong>${esc(item?.name ?? "")}</strong>`, flags: { [MOD]: { display: true } } }).catch(() => {});
        }
    }
    for (const { tok, save } of saves) {
        const degree = save.outcome ?? save.success;
        const applied = [];
        for (const r of spec.save.results?.[degree] ?? []) {
            try {
                if (r.dead) {
                    applied.push(t("Results.Dies"));
                    killed.push(tok);
                    await tok.actor.update({ "system.attributes.hp.value": 0 }).catch(() => {});
                    if (tok.actor.type === "character") await tok.actor.increaseCondition?.("dying", { value: 4 }).catch(() => {});
                    continue;
                }
                if (r.bleed) {
                    await applyRoll(await new (damageRollClass())(`${r.bleed}[persistent,bleed]`).evaluate(), tok, { item, origin: commander });
                    applied.push(t("Results.Bleed", { n: r.bleed }));
                    continue;
                }
                const condition = game.pf2e?.ConditionManager?.getCondition?.(r.slug);
                const duration = r.rounds ? { value: r.rounds, unit: "rounds", expiry: "turn-start", sustained: false } : null;
                applied.push(await addCondition({ actor: tok.actor, token: tok, item, sourceName: item?.name ?? "", degree, origin: commander, originToken: commanderToken?.document ?? commanderToken, slug: r.slug, uuid: conditionUuid(r.slug), name: condition?.name ?? r.slug, img: condition?.img, value: r.value ?? null, duration }));
            } catch (err) {
                warn("Tactic result", err);
            }
        }
        if (damage) {
            const mult = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 }[degree] ?? 1;
            const roll = mult ? splitAlter(damage, mult, mult) : null;
            if (roll) {
                await applyRoll(roll, tok, { item, origin: commander, outcome: degree });
                applied.unshift(t("Results.Damage", { n: Math.floor(roll.total) }));
            }
        }
        const name = tok.playersCanSeeName === false ? t("Prompt.Unknown") : tok.name;
        lines.push(`<li>${esc(name)}: ${esc(applied.filter(Boolean).join(", ") || t("Results.Nothing"))}</li>`);
    }
    if (lines.length) await postNote(`<div class="nga-note-title">${esc(item?.name ?? "")}</div><ul class="nga-lines">${lines.join("")}</ul>`, { actor: commander });
    if (spec.save.then === "sanguineHeal") await sanguineHeal(message, data);
    if (data.slug === "bloody-guillotine" && killed.length) await More.guillotine(message, commander, killed).catch((err) => warn("Bloody Guillotine", err));
}

/* ---------- Tactic specials ---------- */

async function effectOn(actor, data, origin, item) {
    const token = tokenOf(actor);
    const source = {
        type: "effect",
        img: item?.img ?? "icons/svg/aura.svg",
        ...data,
        system: { tokenIcon: { show: true }, rules: [], context: effectContext(origin, tokenOf(origin)?.document, item, actor, token?.document), ...(data.system ?? {}) },
        flags: { [MOD]: { commander: true, ...(data.flags?.[MOD] ?? {}) } },
    };
    const [made] = (await actor.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Effect", err))) ?? [];
    return made ?? null;
}

const untilYourNextTurn = { value: 1, unit: "rounds", expiry: "turn-start", sustained: false };
const OFF_GUARD = "Compendium.pf2e.conditionitems.Item.AJh5ex99aV6VTggg";

/** Pincer Attack: opponents next to a responder are off-guard to melee attacks from the commander and the responders */
async function pincer(message, data, commander, responders) {
    const tokens = responders.map((r) => r.token).filter(Boolean);
    const enemies = enemiesNear(commander, tokens, 5);
    if (!enemies.length) return;
    const marks = enemies.map((e, i) => ({ key: "TokenMark", slug: `pnca-pincer-${i}`, uuid: e.uuid }));
    const predicate = ["item:melee", { or: enemies.map((_e, i) => `target:mark:pnca-pincer-${i}`) }];
    const rules = [...marks, { key: "EphemeralEffect", selectors: ["strike-attack-roll"], uuid: OFF_GUARD, predicate }];
    const actors = new Set([commander, ...responders.map((r) => r.actor)].filter(Boolean));
    for (const a of actors) await effectOn(a, { name: t("Effects.Pincer"), system: { description: { value: `<p>${esc(t("Effects.PincerText"))}</p>` }, duration: untilYourNextTurn, rules } }, commander, message.item);
}

/** Piranha Assault: squadmates ignore resistance equal to the commander's level against the designated creature */
async function piranha(message, data, commander) {
    const target = fromUuidQuiet(data.target);
    if (!target) return;
    const level = commander?.level ?? 1;
    for (const s of data.signalled) {
        const a = actorOf(s.actor);
        if (!a) continue;
        await effectOn(a, {
            name: t("Effects.Piranha", { name: target.name }),
            system: {
                description: { value: `<p>${esc(t("Effects.PiranhaText", { n: level }))}</p>` },
                duration: { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
                rules: [{ key: "TokenMark", slug: "pnca-piranha", uuid: target.uuid }, { key: "RollOption", domain: "damage", option: `pnca-piranha-${level}`, predicate: ["target:mark:pnca-piranha"] }],
            },
        }, commander, message.item);
    }
}

/** Wait For It...: +1 circumstance to AC and saves while Delaying or Readying */
async function waitForIt(message, data, commander) {
    for (const s of data.signalled) {
        const a = actorOf(s.actor);
        if (!a) continue;
        await effectOn(a, {
            name: t("Effects.WaitForIt"),
            system: {
                description: { value: `<p>${esc(t("Effects.WaitForItText"))}</p>` },
                duration: { value: 1, unit: "rounds", expiry: "turn-end", sustained: false },
                rules: [{ key: "FlatModifier", selector: ["ac", "saving-throw"], type: "circumstance", value: 1, slug: "pnca-wait-for-it" }],
            },
        }, commander, message.item);
    }
}

/** The Bigger They Are: the first squadmate's check gets +1 per other squadmate who answered (up to +4) */
async function bigger(message, data, commander, responders) {
    const assisting = Math.min(4, responders.length - 1);
    const lead = responders[0]?.actor;
    if (!lead || assisting <= 0) return;
    await penaltyEffect(lead, EFFECTS.biggerTheyAre, assisting, commander, message.item);
}

/** Valkyrie's Charge: 80 HP to each squadmate signalled, first */
async function valkyrie(message, data, commander) {
    const names = [];
    for (const s of data.signalled) {
        const tok = fromUuidQuiet(s.token);
        if (!tok?.actor) continue;
        const healed = await heal(tok.actor, 80);
        names.push(t("Results.Healed", { name: tok.name, n: healed }));
        if (tok.actor.hasCondition?.("unconscious") && (tok.actor.system?.attributes?.hp?.value ?? 0) > 0) {
            await tok.actor.decreaseCondition?.("unconscious", { forceRemove: true }).catch(() => {});
            await tok.actor.decreaseCondition?.("prone", { forceRemove: true }).catch(() => {});
        }
    }
    if (names.length) await postNote(`<div class="nga-note-title">${esc(message.item?.name ?? "")}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`, { actor: commander });
}

/** Sanguine Revitalization: 10d6 healing to each squadmate in a 20-foot emanation (around the commander) */
async function sanguineHeal(message, data) {
    if (data.healed) return;
    await message.update({ [`flags.${MOD}.tactic.healed`]: true });
    const commander = actorOf(data.commander);
    const center = tokenOf(commander);
    const DamageRoll = damageRollClass();
    if (!center || !DamageRoll) return;
    const roll = await new DamageRoll("10d6[healing]").evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: commander }), flavor: `<strong>${esc(message.item?.name ?? "")}</strong>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    const names = [];
    for (const s of data.signalled) {
        const tok = fromUuidQuiet(s.token);
        if (tok?.actor && (tok.actor === commander || distanceBetween(center.document ?? center, tok) <= 20)) names.push(t("Results.Healed", { name: tok.name, n: await heal(tok.actor, Math.floor(roll.total)) }));
    }
    if (names.length) await postNote(`<div class="nga-note-title">${esc(message.item?.name ?? "")}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`, { actor: commander });
}

/* ---------- The tactic's card ---------- */

function avatar(token, actor) {
    const src = token?.texture?.src ?? actor?.img;
    return src ? `<img class="nga-save-avatar" src="${esc(src)}" alt="">` : `<span class="nga-save-avatar">${esc((actor?.name ?? "?").slice(0, 1))}</span>`;
}

/** Every client: the squad's answers on the tactic's card */
export function renderTactic(message, html) {
    const data = message.flags?.[MOD]?.tactic;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!data?.signalled || !root || root.querySelector(".pnca-tactic")) return;
    const spec = TACTICS[data.slug] ?? {};
    const extra = new Set(data.extra ?? []);
    const rows = data.signalled.map((s) => {
        const actor = actorOf(s.actor);
        const token = fromUuidQuiet(s.token);
        const r = actor ? data.responses?.[actor.id] : null;
        let tag;
        if (s.self) tag = `<span class="nga-save-quiet">${esc(t("Card.Commander"))}</span>`;
        else if (!r) tag = `<span class="nga-save-quiet nga-save-wait">${esc(t("Card.Waiting"))}</span>`;
        else if (r.declined) tag = `<span class="nga-save-quiet">${esc(t("Card.Declined"))}</span>`;
        else tag = `<span class="nga-chip nga-chip-success">${esc(r.label ?? t("Card.Responded"))}</span>`;
        if (extra.has(s.actor)) tag += ` <span class="nga-chip pnca-chip-extra">${esc(r?.extraUsed ? t("Card.ExtraUsed") : t("Card.Extra"))}</span>`;
        return `<li class="nga-save-row" data-token="${esc(token?.uuid ?? "")}"><div class="nga-save-line">${avatar(token, actor)}<div class="nga-save-who"><strong class="nga-save-name">${esc(token?.name ?? actor?.name ?? "?")}</strong><div class="nga-save-tag">${tag}</div></div></div></li>`;
    });
    const target = fromUuidQuiet(data.target);
    const meta = [];
    if (target) meta.push(t("Card.Target", { name: target.playersCanSeeName === false && !game.user.isGM ? t("Prompt.Unknown") : target.name }));
    const canRun = game.user.isGM || message.isAuthor;
    const tools = [];
    if (canRun && ["manual", "onHit"].includes(spec.save?.mode) && !data.savesStarted) {
        tools.push(`<button type="button" class="nga-save-head-btn nga-suggested" data-pnca-saves data-tooltip="${esc(t("Card.SavesHint"))}">${esc(t("Card.Saves"))}</button>`);
    }
    if (game.user.isGM && waitingFor(data).length) tools.push(`<button type="button" class="nga-save-head-btn" data-pnca-skip data-tooltip="${esc(t("Card.SkipHint"))}">${esc(t("Card.Skip"))}</button>`);
    const notes = [];
    if (data.outside?.length) notes.push(t("Card.Outside", { names: data.outside.join(", ") }));
    if (spec.note) notes.push(t(`Notes.${spec.note}`));
    if (spec.combine) notes.push(t("Notes.Combine"));
    const section = document.createElement("section");
    section.className = "nga-saves pnca-tactic";
    section.innerHTML = `<header class="nga-saves-head"><h3>${esc(t("Card.Squad"))}</h3><span class="nga-saves-meta">${esc(meta.join(" · "))}</span>${tools.length ? `<span class="nga-head-tools">${tools.join("")}</span>` : ""}</header>
<ul class="nga-saves-list">${rows.join("")}</ul>${notes.length ? `<p class="nga-saves-extra-note">${esc(notes.join(" "))}</p>` : ""}`;
    section.querySelector("[data-pnca-saves]")?.addEventListener("click", async (event) => {
        event.preventDefault();
        event.currentTarget.disabled = true;
        const commander = actorOf(data.commander);
        const mine = [...(game.user.targets ?? [])].map((tk) => tk.document).filter((d) => d?.actor && isEnemyOf(commander, d.actor));
        const tokens = mine.length ? mine : target ? [target] : [];
        if (!tokens.length) {
            ui.notifications?.warn(t("Card.TargetFirst"));
            event.currentTarget.disabled = false;
            return;
        }
        await asGM({ action: "cmdStartSaves", message: message.id, tokens: tokens.map((tk) => tk.uuid) });
    });
    section.querySelector("[data-pnca-skip]")?.addEventListener("click", async (event) => {
        event.preventDefault();
        const responses = { ...(data.responses ?? {}) };
        for (const s of waitingFor(data)) responses[actorOf(s.actor).id] = { declined: true, at: Date.now() };
        await message.update({ [`flags.${MOD}.tactic.responses`]: responses });
        await afterResponses(game.messages.get(message.id) ?? message);
    });
    const anchor = root.querySelector(".message-content") ?? root;
    anchor.appendChild(section);
}

onGM("cmdStartSaves", async ({ message, tokens }) => {
    const msg = game.messages.get(message);
    if (!msg) return false;
    // Mirrored Wall: a penalty for every squadmate past the first who joined in
    const data = msg.flags?.[MOD]?.tactic;
    const penalties = {};
    if (data?.slug === "mirrored-wall") {
        const extra = Math.min(4, Math.max(0, respondersOf(data).length - 1));
        if (extra) for (const u of tokens) penalties[u] = extra;
    }
    await startSaves(msg, tokens.map(fromUuidQuiet).filter(Boolean), penalties);
    return true;
});

/* -------------------------------------------- */
/*  Banner feats                                */
/* -------------------------------------------- */

/** Banner feats with a save: who saves (enemies in the aura) and what each result does */
export const BANNER_SAVES = {
    "confusing-commands": { save: { stat: "will", results: { failure: [{ slug: "confused", rounds: 1 }], criticalFailure: [{ slug: "confused", rounds: 2 }] } } },
    "guillotine-witnesses": { save: { stat: "will", traits: ["emotion", "mental"], results: { failure: [{ slug: "sickened", value: 1, rounds: 1 }], criticalFailure: [{ slug: "sickened", value: 2, rounds: 1 }] } } },
};

async function bannerFeat(message, slug) {
    const commander = message.actor ?? message.item?.actor;
    if (!commander) return;
    await asGM({ action: "cmdBannerFeat", message: message.id, slug, commander: commander.uuid });
}

onGM("cmdBannerFeat", async ({ message, slug, commander }) => {
    const msg = game.messages.get(message);
    const doc = await fromUuid(commander).catch(() => null);
    if (!msg || !doc) return false;
    const item = msg.item;
    const allies = alliesInBanner(doc);
    const origin = { origin: doc, originToken: tokenOf(doc)?.document, item };
    const names = [];
    switch (slug) {
        case "defiant-banner":
        case "pennant-of-victory": {
            for (const tok of allies) {
                if (await addEffectFromUuid(tok.actor, slug === "defiant-banner" ? EFFECTS.defiantBanner : EFFECTS.pennant, { ...origin, token: tok }).catch((err) => warn(slug, err))) names.push(tok.name);
            }
            break;
        }
        case "quickening-banner": {
            for (const tok of allies) {
                if (tok.actor === doc) continue;
                const condition = game.pf2e?.ConditionManager?.getCondition?.("quickened");
                await addCondition({ actor: tok.actor, token: tok, item, sourceName: item?.name ?? "", origin: doc, originToken: origin.originToken, slug: "quickened", uuid: conditionUuid("quickened"), name: condition?.name ?? "Quickened", img: condition?.img, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false } }).catch((err) => warn(slug, err));
                names.push(tok.name);
            }
            break;
        }
        case "rallying-banner": {
            const level = doc.level ?? 8;
            const dice = Math.max(4, 4 + Math.floor((level - 8) / 2));
            const DamageRoll = damageRollClass();
            if (!DamageRoll) break;
            const roll = await new DamageRoll(`${dice}d6[healing]`).evaluate();
            await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: doc }), flavor: `<strong>${esc(item?.name ?? "")}</strong>`, flags: { [MOD]: { display: true } } }).catch(() => {});
            // Halved outside combat
            const amount = game.combat?.started ? Math.floor(roll.total) : Math.floor(roll.total / 2);
            for (const tok of allies) {
                if (tok.actor === doc) continue;
                names.push(t("Results.Healed", { name: tok.name, n: await heal(tok.actor, amount) }));
            }
            break;
        }
        case "banners-inspiration": {
            for (const tok of allies) {
                const a = tok.actor;
                if ((a.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.inspirationImmune)) continue;
                if (a.hasCondition?.("frightened")) await a.decreaseCondition("frightened").catch(() => {});
                await effectOn(a, { name: t("Effects.InspirationImmune"), system: { description: { value: `<p>${esc(t("Effects.InspirationImmuneText"))}</p>` }, duration: { value: 10, unit: "minutes", expiry: "turn-start", sustained: false } }, flags: { [MOD]: { inspirationImmune: true } } }, doc, item);
                names.push(tok.name);
            }
            break;
        }
        case "banner-twirl": {
            const self = tokenOf(doc);
            for (const tok of canvas?.scene?.tokens ?? []) {
                if (!tok.actor || isEnemyOf(doc, tok.actor)) continue;
                if (tok.actor !== doc && distanceBetween(self?.document ?? self, tok) > 5) continue;
                await effectOn(tok.actor, { name: t("Effects.Twirl"), system: { description: { value: `<p>${esc(t("Effects.TwirlText"))}</p>` }, duration: untilYourNextTurn, rules: [{ key: "RollOption", domain: "all", option: "pnca-banner-twirl" }] } }, doc, item);
                names.push(tok.name);
            }
            break;
        }
        case "confusing-commands": {
            const enemies = enemiesInBanner(doc).filter((tok) => !(tok.actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.confusingImmune));
            await msg.update({ [`flags.${MOD}.bannerSave`]: { slug, commander: doc.uuid } });
            await startSaves(game.messages.get(msg.id), enemies);
            return true;
        }
        default:
            return false;
    }
    if (names.length) await postNote(`<div class="nga-note-title">${esc(item?.name ?? "")}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`, { actor: doc });
    return true;
});

/* -------------------------------------------- */
/*  Strike feats                                */
/* -------------------------------------------- */

const STRIKE_FEATS = ["set-up-strike", "guiding-shot", "unsteadying-strike"];
/** The commander used a Strike feat: the next Strike they make carries it (actor uuid → { slug, until }) */
const pendingStrike = new Map();

/** The GM sees every card: remember Strike feats, then act on the Strike's result */
export async function onCreateGM(message) {
    if (!on("enabled")) return;
    const item = message.item;
    const actor = message.actor;
    const ctx = ctxOf(message);
    if (on("cmdStrikeFeats") && item && STRIKE_FEATS.includes(slugOf(item)) && (!ctx || ctx.type === "self-effect")) {
        pendingStrike.set(actor?.uuid, { slug: slugOf(item), until: Date.now() + 60_000, feat: item });
        return;
    }
    if (ctx?.type === "attack-roll") {
        await onAttackRoll(message).catch((err) => warn("Tactic Strike", err));
        await nextAttackUsed(message).catch((err) => warn("Next attack", err));
        const pending = pendingStrike.get(actor?.uuid);
        if (pending) {
            pendingStrike.delete(actor.uuid);
            if (pending.until > Date.now() && ["success", "criticalSuccess"].includes(ctx.outcome)) await strikeFeatHit(message, pending).catch((err) => warn("Strike feat", err));
        }
    }
    if (ctx?.type === "skill-check" && on("cmdBanner")) await shieldedRecovery(message).catch((err) => warn("Shielded Recovery", err));
    await More.onSeek(message).catch((err) => warn("Seek and Destroy", err));
    await More.onDamage(message).catch((err) => warn("Seek and Destroy", err));
}

async function strikeFeatHit(message, pending) {
    const commander = message.actor;
    const ctx = ctxOf(message);
    const target = ctx.target?.token ? fromUuidQuiet(ctx.target.token) : null;
    if (!target?.actor) return;
    const crit = ctx.outcome === "criticalSuccess";
    const feat = pending.feat;
    const origin = { origin: commander, originToken: tokenOf(commander)?.document, item: feat };
    if (pending.slug === "unsteadying-strike") {
        await addEffectFromUuid(target.actor, EFFECTS.unsteadying, { ...origin, token: target });
        return;
    }
    // The next creature other than you to attack the target: put on every ally, taken off after the first attack
    const allies = (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && tok.actor !== commander && !isEnemyOf(commander, tok.actor) && tok.actor.alliance === commander.alliance);
    const extras = [];
    if (hasFeat(commander, "targeting-strike")) extras.push(EFFECTS.targetingStrike);
    if (hasFeat(commander, "fortunate-blow")) extras.push(EFFECTS.fortunateBlow);
    for (const tok of allies) {
        if (pending.slug === "guiding-shot") await markedEffect(tok.actor, EFFECTS.guidingShot, target, { bonus: crit ? 2 : 1 }, commander, feat);
        else {
            await effectOn(tok.actor, {
                name: t("Effects.SetUp", { name: target.name }),
                system: { description: { value: `<p>${esc(t("Effects.SetUpText"))}</p>` }, duration: untilYourNextTurn, rules: [{ key: "TokenMark", slug: "pnca-set-up", uuid: target.uuid }, { key: "EphemeralEffect", selectors: ["attack-roll"], uuid: OFF_GUARD, predicate: ["target:mark:pnca-set-up"] }] },
                flags: { [MOD]: { nextAttack: target.uuid } },
            }, commander, feat);
        }
        for (const uuid of extras) await markedEffect(tok.actor, uuid, target, null, commander, feat);
    }
}

/** A system effect with a TokenMark, marked on this target (and its choice made) */
async function markedEffect(actor, uuid, target, choice, origin, item) {
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc || !actor) return;
    const source = doc.toObject();
    for (const rule of source.system.rules ?? []) {
        if (rule.key === "TokenMark") rule.uuid = target.uuid;
        if (rule.key === "ChoiceSet" && choice && rule.flag in choice) foundry.utils.setProperty(source, `flags.system.rulesSelections.${rule.flag}`, choice[rule.flag]);
    }
    source.system.context = effectContext(origin, tokenOf(origin)?.document, item, actor, tokenOf(actor)?.document);
    foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
    foundry.utils.setProperty(source, `flags.${MOD}.nextAttack`, target.uuid);
    await actor.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Effect", err));
}

/** Someone attacked a marked target: only the first attacker gets the bonus, so the others' copies come off */
async function nextAttackUsed(message) {
    const ctx = ctxOf(message);
    const target = ctx.target?.token;
    if (!target) return;
    const attacker = message.actor;
    const has = (actor) => (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.nextAttack === target);
    if (!has(attacker).length) return;
    for (const tok of canvas?.scene?.tokens ?? []) {
        const effects = has(tok.actor);
        if (!effects.length) continue;
        // The attacker keeps Targeting Strike for this Strike's damage; it ends at the start of the commander's turn
        const remove = tok.actor === attacker ? effects.filter((e) => !/targeting-strike/.test(e.system?.slug ?? e.slug ?? "")) : effects;
        if (remove.length) await tok.actor.deleteEmbeddedDocuments("Item", remove.map((e) => e.id)).catch(() => {});
    }
}

/** Shielded Recovery: Battle Medicine while holding a shield gives the patient +1 AC and Reflex */
async function shieldedRecovery(message) {
    const ctx = ctxOf(message);
    const actor = message.actor;
    if (!hasFeat(actor, "shielded-recovery") || !actor.heldShield) return;
    const options = ctx.options ?? [];
    if (!options.includes("action:battle-medicine") && !options.includes("feat:battle-medicine") && !/battle-medicine/.test(ctx.slug ?? "")) return;
    if (!["success", "criticalSuccess"].includes(ctx.outcome)) return;
    const patient = ctx.target?.token ? fromUuidQuiet(ctx.target.token) : null;
    if (patient?.actor) await addEffectFromUuid(patient.actor, EFFECTS.shieldedRecovery, { origin: actor, originToken: tokenOf(actor)?.document, token: patient });
}

/* -------------------------------------------- */
/*  Wiring                                      */
/* -------------------------------------------- */

/** The user's client: their own cards */
export async function onCreateMine(message) {
    if (!on("enabled")) return;
    const item = message.item;
    const actor = message.actor ?? item?.actor;
    const type = ctxOf(message)?.type;
    if (type === "initiative" && isCommander(message.actor)) {
        await More.onInitiative(message).catch((err) => warn("Initiative", err));
        return;
    }
    if (!item || !isCommander(actor) || (type && type !== "self-effect")) return;
    const slug = slugOf(item);
    if (isTactic(item) && on("cmdTactics")) {
        await signalTactic(message).catch((err) => warn("Tactic", err));
        return;
    }
    if (slug === "plant-banner" && on("cmdBanner")) {
        await plantBanner(actor, message.token ?? tokenOf(actor), message).catch((err) => warn("Plant Banner", err));
        return;
    }
    if (on("cmdBanner") && ["defiant-banner", "pennant-of-victory", "quickening-banner", "rallying-banner", "banners-inspiration", "banner-twirl", "confusing-commands"].includes(slug)) {
        await bannerFeat(message, slug).catch((err) => warn(item.name, err));
    }
}

/** The abilities this file automates (General Automations leaves the rest of the commander alone) */
export const HANDLED = [
    ...Object.keys(TACTICS), "plant-banner", "defiant-banner", "pennant-of-victory", "quickening-banner", "rallying-banner", "banners-inspiration",
    "banner-twirl", "confusing-commands", "set-up-strike", "guiding-shot", "unsteadying-strike", "targeting-strike", "fortunate-blow",
    "shielded-recovery", "commanders-banner", "tactics", "drilled-reactions", "drilled-reflexes", "practiced-reflexes", "claim-the-field",
    "battle-tested-companion", "peerless-mascot-companion", "glorious-banner", "commanders-companion",
    "adaptive-stratagem", "rapid-assessment", "expert-tactician", "master-tactician", "legendary-tactician",
];

/** Character sheet: a "Squad" button in the header for commanders */
export function headerButtons(sheet, buttons) {
    const actor = sheet?.actor;
    if (!on("cmdSquad") || !actor?.isOwner || !isCommander(actor)) return;
    buttons.unshift({ label: t("Squad.Button"), class: "pnca-squad-button", icon: "fa-solid fa-flag", onclick: () => pickSquad(actor) });
    if (More.on("cmdPrepared")) buttons.unshift({ label: t("Prepared.Button"), class: "pnca-tactics-button", icon: "fa-solid fa-chess", onclick: () => More.pickTactics(actor) });
}

export function headerControls(app, controls) {
    const actor = app?.document ?? app?.actor;
    if (!on("cmdSquad") || !actor?.isOwner || !isCommander(actor)) return;
    controls.unshift({ label: t("Squad.Button"), icon: "fa-solid fa-flag", action: "pncaSquad", onClick: () => pickSquad(actor) });
    if (More.on("cmdPrepared")) controls.unshift({ label: t("Prepared.Button"), icon: "fa-solid fa-chess", action: "pncaTactics", onClick: () => More.pickTactics(actor) });
}

/** Rest for the Night (on the client that ran it): the commander's player drills a new squad */
export async function onRest(actor) {
    if (!isCommander(actor)) return;
    if (on("cmdSquad")) await askOwner(actor, { kind: "cmdPickSquad", actor: actor.uuid }, 600_000).catch(() => null);
    if (More.on("cmdPrepared")) await askOwner(actor, { kind: "cmdPickTactics", actor: actor.uuid }, 600_000).catch(() => null);
}

/** End of a turn: Protective Screen ends at the end of the screened creature's next turn */
export async function onEndTurn(combatant) {
    if (!isActiveGM()) return;
    await More.onEndTurn(combatant).catch((err) => warn("Protective Screen", err));
}
onAsk("cmdPickSquad", async ({ actor }) => {
    const doc = await fromUuid(actor).catch(() => null);
    return doc ? !!(await pickSquad(doc)) : false;
});

export const internals = { stateOf, saveState, slugOf, hasFeat, actorOf, respondersOf, recentTactics, effectOn };

export const _test = { stateOf, squadOf, bannerOf, inBanner, alliesInBanner, tacticSpec, tacticFromText, signalTactic, runTactic, afterResponses, onHitSaves, applySaveResults, renderTactic, drilledCount, waitingFor, respondersOf, strikeFeatHit, nextAttackUsed, pendingStrike, feetFromPoint };
