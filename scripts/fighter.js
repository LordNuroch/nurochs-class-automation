/**
 * Fighter
 *
 * - Strike riders: after a fighter feat's card, the fighter's next Strike gets what the feat says it does on a hit,
 *   critical hit or miss (off-guard, grabbed, slowed, Dazing Blow's save, the failure damage of Certain Strike, Brutal
 *   Finish and Advantageous Assault, Assisting Shot's bonus for the next ally, Overwhelming Blow…). Shoves, pulls,
 *   repositions and trips are offered; the player moves the token.
 * - Two- and three-Strike feats: after the first Strike, a prompt offers the next one with each eligible weapon,
 *   at the same multiple attack penalty the player chose for the first (the feat's own penalty comes from the system's
 *   rules). Double Slice's hits are rolled as one combined damage roll and applied once.
 * - Passives: Bravery (frightened 1 lower when gained), Resounding Bravery, Disorienting Opening, Shatter Defenses'
 *   lasting off-guard, and Combat Flexibility's daily feats.
 *
 * Everything starts on the fighter's own client (their cards and rolls); changes to other creatures go through the GM.
 */

import {
    MOD, warn, esc, isActiveGM, ctxOf, tokenOf, isEnemyOf, onAsk, onGM, askOwner, asGM,
    addCondition, conditionUuid, effectContext, applyRoll, damageRollClass, postNote,
} from "./core.js";

const GEN = "nurochs-general-automations";
const gen = () => game.modules.get(GEN)?.api ?? null;
const engine = () => gen()?.engine ?? globalThis.NurochEngine ?? null;
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Fighter.${key}`, data) : game.i18n.localize(`${MOD}.Fighter.${key}`));
const sluggify = (s) => game.pf2e?.system?.sluggify?.(s ?? "") ?? String(s ?? "").toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const slugOf = (item) => item?.slug ?? item?.system?.slug ?? sluggify(item?.name);
const hasFeat = (actor, slug) => (actor?.itemTypes?.feat ?? []).some((f) => slugOf(f) === slug);
const fromUuidQuiet = (uuid) => {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
};
const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return true;
    }
};
const on = (key) => setting("enabled") !== false && setting(key) !== false;
const HIT = ["success", "criticalSuccess"];
const MISS = ["failure", "criticalFailure"];

export const EFFECTS = {
    assistingShot: "Compendium.pf2e.feat-effects.Item.Effect: Assisting Shot",
    resoundingBravery: "Compendium.pf2e.feat-effects.Item.Effect: Resounding Bravery",
};
const OFF_GUARD = "Compendium.pf2e.conditionitems.Item.AJh5ex99aV6VTggg";

/* Durations (the context's origin decides whose turn ends them) */
const END_OF_YOUR_TURN = { value: 0, unit: "rounds", expiry: "turn-end", sustained: false };
const START_OF_YOUR_NEXT_TURN = { value: 1, unit: "rounds", expiry: "turn-start", sustained: false };
const END_OF_YOUR_NEXT_TURN = { value: 1, unit: "rounds", expiry: "turn-end", sustained: false };

export function isFighter(actor) {
    if (!actor?.isOfType?.("character")) return false;
    if (actor.class && slugOf(actor.class) === "fighter") return true;
    return (actor.itemTypes?.feat ?? []).some((f) => slugOf(f) === "fighter-dedication" || (f.system?.traits?.value ?? []).includes("fighter"));
}

/**
 * What each feat's Strike does.
 * hit / crit / fail: what happens (crit falls back to hit); ops:
 *   { cond, value, dur, on: "target"|"self" }   a condition, timed
 *   { offer: "shove"|"pull"|"reposition"|"trip"|"disarm", feet }   offered; the player moves the token
 *   { save: { stat, results } }   the target saves against the class DC (on the feat's card)
 *   { damage: "noDice"|"diceCount"|"weaponDie" }   failure damage
 *   { nextAlly: "assistingShot", bonus }   the next ally to attack the target gets the effect
 *   { note }   a reminder on the card
 * strikes: how many Strikes (the prompt offers the rest); combine: the hits' damage is combined
 * always: ops after the Strike whatever the result; before: ops when the card is posted
 */
export const FEATS = {
    "exacting-strike": { fail: [{ note: "Exacting" }] },
    "snagging-strike": { hit: [{ cond: "off-guard", dur: START_OF_YOUR_NEXT_TURN }] },
    "brutish-shove": { hit: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }, { offer: "shove" }], fail: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }, { offer: "shove", flingingOnly: true }] },
    "dragging-strike": { hit: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }, { offer: "pull", feet: 5 }], fail: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }] },
    "sleek-reposition": { hit: [{ offer: "reposition" }], fail: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }] },
    "combat-grab": { hit: [{ cond: "grabbed", dur: END_OF_YOUR_NEXT_TURN }] },
    "shatter-defenses": { hit: [{ shatter: true }] },
    "dazing-blow": { hit: [{ save: { stat: "fortitude", traits: ["incapacitation"], results: { success: [{ slug: "stunned", value: 1 }], failure: [{ slug: "stunned", value: 2 }], criticalFailure: [{ slug: "stunned", value: 3 }] } } }] },
    "debilitating-shot": { hit: [{ cond: "slowed", value: 1, dur: END_OF_YOUR_NEXT_TURN, theirTurn: true }] },
    "felling-strike": { hit: [{ note: "Felling" }], crit: [{ note: "Felling" }, { grounded: true }] },
    "assisting-shot": { hit: [{ nextAlly: "assistingShot", bonus: 1 }], crit: [{ nextAlly: "assistingShot", bonus: 2 }] },
    "disarming-twist": { hit: [{ offer: "disarm" }], fail: [{ cond: "off-guard", dur: END_OF_YOUR_TURN }] },
    "certain-strike": { fail: [{ damage: "noDice" }] },
    "advantageous-assault": { fail: [{ damage: "diceCount" }] },
    "brutal-finish": { fail: [{ damage: "weaponDie" }], always: [{ note: "TurnEnds" }] },
    "overwhelming-blow": { hitIsCrit: true, always: [{ cond: "stunned", value: 1, on: "self" }, { cond: "off-guard", dur: START_OF_YOUR_NEXT_TURN, on: "self" }] },
    "flinging-charge": { hit: [{ nextMelee: true }] },
    "parting-shot": { before: [{ offGuardForThis: true }] },
    "positioning-assault": { hit: [{ offer: "reposition", feet: 5 }] },
    "slam-down": { hit: [{ offer: "trip" }] },
    "guiding-finish": { hit: [{ offer: "reposition", feet: 10 }], fail: [{ offer: "reposition", feet: 5 }] },
    "revealing-stab": { hit: [{ note: "Revealing" }] },
    // Plain Strikes: automated so their Strikes roll and apply as usual (and the system's toggle is switched on)
    "sudden-charge": {},
    "dashing-strike": {},
    "lunge": {},
    "sudden-leap": {},
    "halyard-strike": {},
    "dual-handed-assault": {},
    "united-assault": {},
    "incredible-aim": {},
    "vicious-swing": {},
    "barreling-charge": {},
    "sever-space": { always: [{ note: "SeverSpace" }] },
    "knock-sense": { hit: [{ note: "KnockSense" }] },
    "incredible-ricochet": { before: [{ selfOption: "incredible-ricochet" }] },
    "intimidating-strike": { hit: [{ cond: "frightened", value: 1 }], crit: [{ cond: "frightened", value: 2 }] },
    "everstand-strike": { hit: [{ raiseShield: true }] },
    "combat-assessment": { hit: [{ note: "Assessment" }], crit: [{ note: "AssessmentCrit" }] },
    // Several targets
    "whirlwind-strike": { many: "reach" },
    "impossible-volley": { many: "targets", sameDamage: true, option: "impossible-volley" },
    "swipe": { swipe: true },
    "haft-beatdown": { strikes: 4, sameWeapon: true, sameTarget: true, mapPlan: [0, 0, 2, 2] },
    // Two- and three-Strike feats
    "double-slice": { strikes: 2, kind: "melee", otherWeapon: true, sameTarget: true, combine: true, option: "double-slice-second", optionOn: "second" },
    "two-weapon-flurry": { strikes: 2, otherWeapon: true, mapStep: 1 },
    "double-shot": { strikes: 2, kind: "ranged", sameWeapon: true, otherTarget: true, option: "double-shot", optionOn: "all" },
    "rebounding-toss": { strikes: 2, kind: "ranged", sameWeapon: true, otherTarget: true, onlyIfHit: true, near: 10 },
    "quick-reversal": { strikes: 2, kind: "melee", sameWeapon: true, otherTarget: true },
};

/** The feats this file automates */
export const HANDLED = [...Object.keys(FEATS), "determination", "dazzling-display", "triple-shot", "crashing-slam", "flinging-shove", "bravery", "resounding-bravery", "disorienting-opening", "combat-flexibility", "improved-flexibility", "ultimate-flexibility"];

/* -------------------------------------------- */
/*  The feat's card and the Strike that follows */
/* -------------------------------------------- */

/** actor uuid → { slug, item, until, attacks: [{ message, outcome, target, weapon, map }], card } (this client) */
const pending = new Map();
const WINDOW = 60_000;

/** Preparing a feat's card (the fighter's client): General Automations waits for the hit before asking for saves */
export function onPreCreate(message) {
    if (!on("ftrStrikes")) return;
    const item = message.item;
    const ctx = ctxOf(message);
    if (item && FEATS[slugOf(item)]?.hit?.some((op) => op.save) && !ctx) message.updateSource({ [`flags.${GEN}.saveRequests`]: [] });
    // Overwhelming Blow: a hit is a critical hit
    if (ctx?.type === "attack-roll" && ctx.outcome === "success" && message.actor) {
        const p = pending.get(message.actor.uuid);
        if (p && p.until > Date.now() && FEATS[p.slug]?.hitIsCrit && !p.attacks.length) {
            message.updateSource({ "flags.pf2e.context.outcome": "criticalSuccess", [`flags.${MOD}.upgraded`]: true });
        }
    }
}

/** The fighter's client: their own cards */
export async function onCreateMine(message) {
    if (!on("enabled")) return;
    const actor = message.actor;
    if (!isFighter(actor)) return;
    const ctx = ctxOf(message);
    const item = message.item;
    if (!ctx || ctx.type === "self-effect") {
        const slug = slugOf(item);
        if (slug === "determination" && on("ftrStrikes")) return determination(actor, item).catch((err) => warn(item.name, err));
        if (slug === "dazzling-display" && on("ftrStrikes")) return dazzlingDisplay(actor, item).catch((err) => warn(item.name, err));
        const spec = FEATS[slug];
        if (!item || !spec) return;
        if ((spec.strikes && !on("ftrMulti")) || (!spec.strikes && !on("ftrStrikes"))) return;
        const targets = [...(game.user.targets ?? [])].map((tk) => tk.document).filter(Boolean);
        const target = targets[0] ?? null;
        pending.set(actor.uuid, { slug, item, until: Date.now() + WINDOW, attacks: [], card: message.id, target: target?.uuid ?? null, targets: targets.map((d) => d.uuid) });
        await togglesOn(actor, item).catch((err) => warn(item.name, err));
        if (spec.sameDamage || spec.swipe) {
            gen()?.classes?.hold?.(actor, item);
            await asGM({ action: "ftrHold", actor: actor.uuid, item: item.name });
        }
        if (spec.many) {
            for (const op of spec.before ?? []) await beforeOp(op, actor, target, item).catch((err) => warn(item.name, err));
            await manyTargets(actor, pending.get(actor.uuid), spec).catch((err) => warn(item.name, err));
            return;
        }
        if (p2Double(actor, slug)) {
            await doubleShotFirst(actor, pending.get(actor.uuid), spec).catch((err) => warn(item.name, err));
            return;
        }
        if (spec.combine) {
            gen()?.classes?.hold?.(actor, item);
            await asGM({ action: "ftrHold", actor: actor.uuid, item: item.name });
        }
        for (const op of spec.before ?? []) await beforeOp(op, actor, target, item).catch((err) => warn(item.name, err));
        return;
    }
    if (ctx.type === "damage-roll") {
        // A multi-Strike feat keeps its toggle until its last Strike
        if (!pending.has(actor.uuid)) await togglesOff(actor).catch(() => {});
        return;
    }
    if (ctx.type === "attack-roll") {
        if (MISS.includes(ctx.outcome) && !pending.get(actor.uuid)?.slug?.match(/certain-strike|advantageous-assault|brutal-finish/)) setTimeout(() => togglesOff(actor).catch(() => {}), 1500);
        await onAttack(message).catch((err) => warn("Fighter Strike", err));
        await passiveOnAttack(message).catch((err) => warn("Fighter", err));
        return;
    }
    if (ctx.type === "saving-throw" && on("ftrPassives")) await resoundingBravery(message).catch((err) => warn("Resounding Bravery", err));
}

/* ---------- Determination, Dazzling Display ---------- */

const PERMANENT = new Set(["dying", "wounded", "doomed", "unconscious", "dead", "persistent-damage"]);

/** Determination: pick a condition to end, or a spell effect to counteract (a Will save as the counteract check) */
async function determination(actor, item) {
    const conditions = (actor.itemTypes?.condition ?? []).filter((c) => !c.isLocked && !PERMANENT.has(c.slug) && c.active !== false);
    const spells = (actor.itemTypes?.effect ?? []).filter((e) => /^Spell Effect:/i.test(e.name ?? "") || e.system?.context?.origin?.item?.includes?.("spell"));
    if (!conditions.length && !spells.length) {
        ui.notifications?.info(t("Determination.Nothing"));
        return;
    }
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const pick = await DialogV2?.wait({
        window: { title: item.name, icon: "fa-solid fa-fist-raised" },
        content: `<p>${esc(t("Determination.Ask"))}</p>`,
        buttons: [
            ...conditions.slice(0, 6).map((c, i) => ({ action: `c${i}`, label: c.name, default: i === 0, callback: () => ({ kind: "condition", doc: c }) })),
            ...spells.slice(0, 4).map((e, i) => ({ action: `e${i}`, label: e.name.replace(/^Spell Effect:\s*/i, ""), callback: () => ({ kind: "spell", doc: e }) })),
            { action: "none", label: t("Next.Done"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!pick) return;
    if (pick.kind === "condition") {
        await pick.doc.delete();
        await postNote(`<div class="nga-note-title">${esc(item.name)}</div><ul class="nga-lines"><li>${esc(t("Determination.Ended", { name: actor.name, what: pick.doc.name }))}</li></ul>`, { actor });
        return;
    }
    const rank = Math.ceil((actor.level ?? 1) / 2);
    await actor.saves?.will?.roll?.({ extraRollOptions: ["counteract", "determination"], label: t("Determination.Counteract", { what: pick.doc.name, rank }) });
    await postNote(`<div class="nga-note-title">${esc(item.name)}</div><ul class="nga-lines"><li>${esc(t("Determination.CounteractNote", { what: pick.doc.name.replace(/^Spell Effect:\s*/i, ""), rank }))}</li></ul>`, { actor });
}

/** Dazzling Display: Demoralize each enemy within 30 feet, one after another (their results come from the system) */
async function dazzlingDisplay(actor, item) {
    const me = tokenOf(actor)?.document ?? tokenOf(actor);
    if (!me) return;
    const enemies = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && isEnemyOf(actor, tk.actor) && distanceOk(me, tk, 30) && !(tk.actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.dazzlingImmune === actor.uuid));
    if (!enemies.length) {
        ui.notifications?.info(t("Many.NoTargets"));
        return;
    }
    const action = game.pf2e?.actions?.get?.("demoralize");
    for (const tok of enemies) {
        aimAt(tok);
        if (action?.use) await action.use({ actors: [actor] }).catch((err) => warn(item.name, err));
        else await game.pf2e?.actions?.demoralize?.({ actors: [actor] });
    }
    await asGM({ action: "ftrDazzled", actor: actor.uuid, tokens: enemies.map((tk) => tk.uuid), name: item.name, img: item.img });
}

onGM("ftrDazzled", async ({ actor, tokens, name, img }) => {
    for (const uuid of tokens) {
        const tok = fromUuidQuiet(uuid);
        if (!tok?.actor) continue;
        await tok.actor.createEmbeddedDocuments("Item", [{ type: "effect", name: t("Dazzling.Immune", { feat: name }), img, system: { description: { value: `<p>${esc(t("Dazzling.ImmuneText"))}</p>` }, duration: { value: 1, unit: "minutes", expiry: "turn-start", sustained: false }, tokenIcon: { show: false }, rules: [] }, flags: { [MOD]: { dazzlingImmune: actor } } }]).catch(() => {});
    }
    return true;
});

/* ---------- The feat's own toggle on the sheet ---------- */

/** actor uuid → [{ domain, option, itemId }] switched on for this Strike (this client) */
const toggled = new Map();
const TOGGLE_SKIP = new Set(["double-slice", "agile-shield-grip"]);

/** The system models many fighter feats as a toggle on the sheet (Vicious Swing's extra dice, Lunge's reach…): on */
async function togglesOn(actor, item) {
    if (TOGGLE_SKIP.has(slugOf(item)) || typeof actor.toggleRollOption !== "function") return;
    const feat = (actor.itemTypes?.feat ?? []).find((f) => slugOf(f) === slugOf(item)) ?? item;
    const list = [];
    for (const rule of feat.system?.rules ?? []) {
        if (rule.key !== "RollOption" || !rule.toggleable || rule.suboptions?.length || !rule.option || /\{/.test(rule.option)) continue;
        const domain = rule.domain ?? "all";
        if (actor.rollOptions?.[domain]?.[rule.option]) continue;
        await actor.toggleRollOption(domain, rule.option, feat.id, true);
        list.push({ domain, option: rule.option, itemId: feat.id });
    }
    if (list.length) {
        toggled.set(actor.uuid, [...(toggled.get(actor.uuid) ?? []), ...list]);
        setTimeout(() => togglesOff(actor).catch(() => {}), WINDOW);
    }
}

async function togglesOff(actor) {
    const list = toggled.get(actor?.uuid);
    if (!list) return;
    toggled.delete(actor.uuid);
    for (const t2 of list) await actor.toggleRollOption?.(t2.domain, t2.option, t2.itemId, false).catch?.(() => {});
}

/* ---------- Several targets: Whirlwind Strike, Impossible Volley ---------- */

function reachOf(actor) {
    const reach = (actor?.system?.actions ?? []).filter((a) => a.type === "strike" && a.ready !== false && !a.item?.isRanged)
        .map((a) => ((a.item?.system?.traits?.value ?? []).some((tr) => /^reach/.test(tr)) ? 10 : 5));
    return Math.max(5, ...reach, Number(actor?.system?.attributes?.reach?.base ?? 5));
}

/** Prompts one Strike per target, all at the multiple attack penalty the player picks for the first */
async function manyTargets(actor, p, spec) {
    const me = tokenOf(actor)?.document ?? tokenOf(actor);
    let targets = (p.targets ?? []).map(fromUuidQuiet).filter((tk) => tk?.actor && isEnemyOf(actor, tk.actor));
    if (spec.many === "reach" && targets.length < 2 && me) {
        const reach = reachOf(actor);
        targets = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && isEnemyOf(actor, tk.actor) && (tk.actor.system?.attributes?.hp?.value ?? 1) > 0 && distanceOk(me, tk, reach));
    }
    if (!targets.length) {
        ui.notifications?.info(t("Many.NoTargets"));
        return;
    }
    const kind = spec.many === "reach" ? "melee" : "ranged";
    const strikes = strikesOf(actor, kind);
    if (!strikes.length) return;
    p.manyTargets = targets.map((tk) => tk.uuid);
    p.many = true;
    // The first: weapon and penalty
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const first = await DialogV2?.wait({
        window: { title: t("Many.Title", { feat: p.item.name, n: targets.length }), icon: "fa-solid fa-swords" },
        content: `<p>${esc(t("Many.Intro", { names: targets.map(nameOf).join(", ") }))}</p>`,
        buttons: [
            ...strikes.slice(0, 2).flatMap((s, si) => s.variants.slice(0, 3).map((v, vi) => ({ action: `s${si}v${vi}`, label: `${s.label ?? s.item?.name} ${v.label?.match(/[+−-]\d+/)?.[0] ?? ""}`.trim(), default: si === 0 && vi === 0, callback: () => ({ s, vi }) }))),
            { action: "none", label: t("Next.Done"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!first) {
        pending.delete(actor.uuid);
        return;
    }
    p.weapon = first.s.item?.id;
    p.variant = first.vi;
    const options = spec.option ? [spec.option] : [];
    for (const tok of targets) {
        if (!pending.has(actor.uuid)) break;
        aimAt(tok);
        p.until = Date.now() + WINDOW;
        const strike = (actor.system?.actions ?? []).find((a) => a.type === "strike" && a.item?.id === p.weapon) ?? first.s;
        await strike.variants[p.variant]?.roll?.({ event: new MouseEvent("click"), options });
    }
    if (spec.sameDamage) await finishSameDamage(actor, p);
    pending.delete(actor.uuid);
    setTimeout(() => togglesOff(actor).catch(() => {}), 3000);
}

function distanceOk(a, b, feet) {
    const size = canvas?.grid?.size ?? 100;
    const per = canvas?.grid?.distance ?? 5;
    const dx = Math.max(0, Math.abs((a.x ?? 0) - (b.x ?? 0)) - ((a.width ?? 1) * size + (b.width ?? 1) * size) / 2 + size);
    const dy = Math.max(0, Math.abs((a.y ?? 0) - (b.y ?? 0)) - ((a.height ?? 1) * size + (b.height ?? 1) * size) / 2 + size);
    return Math.max(dx, dy) / size * per <= feet;
}

function aimAt(tok) {
    try {
        tok?.object?.setTarget?.(true, { releaseOthers: true, groupSelection: false });
    } catch {
        /* the map isn't open */
    }
}

/** One damage roll for every hit (Impossible Volley, Swipe): a critical hit takes it doubled */
async function finishSameDamage(actor, p) {
    gen()?.classes?.release?.(actor);
    await asGM({ action: "ftrRelease", actor: actor.uuid });
    const hits = p.attacks.filter((a) => HIT.includes(a.outcome) && a.target);
    if (!hits.length) return;
    const strike = (actor.system?.actions ?? []).find((a) => a.type === "strike" && a.item?.id === (hits[0].weapon ?? p.weapon));
    const target = fromUuidQuiet(hits[0].target);
    const formula = await Promise.resolve(strike?.damage?.({ getFormula: true, target: target?.object ?? null, mapIncreases: hits[0].map, checkContext: game.messages.get(hits[0].message)?.flags?.pf2e?.context ?? null })).catch(() => null);
    if (!formula) return;
    await asGM({ action: "ftrSameDamage", actor: actor.uuid, formula: String(formula), name: p.item?.name ?? "", hits: hits.map((h) => ({ token: h.target, crit: h.outcome === "criticalSuccess" })) });
}

onGM("ftrSameDamage", async ({ actor, formula, name, hits }) => {
    const attacker = fromUuidQuiet(actor);
    const DamageRoll = damageRollClass();
    if (!DamageRoll) return 0;
    const roll = await new DamageRoll(formula).evaluate();
    const message = await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: attacker }), flavor: `<strong>${esc(t("SameDamage", { feat: name }))}</strong>`, flags: { [MOD]: { display: true, combined: true }, [GEN]: { rowTargets: hits.map((h) => h.token) } } }).catch(() => null);
    for (const h of hits) {
        const tok = fromUuidQuiet(h.token);
        if (!tok?.actor) continue;
        await applyRoll(h.crit ? roll.alter?.(2, 0) ?? roll : roll, tok, { message, origin: attacker });
    }
    return Math.floor(roll.total);
});

/* ---------- Swipe: one attack roll against two adjacent enemies ---------- */

function degreeAgainst(roll, ac) {
    const total = Number(roll?.total);
    if (!Number.isFinite(total) || !Number.isFinite(ac)) return null;
    let d = total >= ac + 10 ? 3 : total >= ac ? 2 : total <= ac - 10 ? 0 : 1;
    const die = (roll.dice ?? []).find((x) => x.faces === 20)?.total ?? roll.dice?.[0]?.total;
    if (die === 20) d = Math.min(3, d + 1);
    else if (die === 1) d = Math.max(0, d - 1);
    return ["criticalFailure", "failure", "success", "criticalSuccess"][d];
}

async function swipeSecond(message, p) {
    const actor = message.actor;
    const first = fromUuidQuiet(p.attacks[0]?.target);
    const me = tokenOf(actor)?.document ?? tokenOf(actor);
    const reach = reachOf(actor);
    const options = (canvas?.scene?.tokens ?? []).filter((tk) => tk !== first && tk.actor && isEnemyOf(actor, tk.actor) && first && distanceOk(first, tk, 5) && me && distanceOk(me, tk, reach));
    if (options.length) {
        const DialogV2 = foundry.applications?.api?.DialogV2;
        const pick = options.length === 1 ? options[0] : await DialogV2?.wait({
            window: { title: t("Swipe.Title"), icon: "fa-solid fa-swords" },
            content: `<p>${esc(t("Swipe.Ask", { name: nameOf(first) }))}</p>`,
            buttons: [...options.slice(0, 4).map((tk, i) => ({ action: `t${i}`, label: nameOf(tk), default: i === 0, callback: () => tk })), { action: "none", label: t("Swipe.Nobody"), callback: () => null }],
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        if (pick?.actor) {
            const ac = Number(pick.actor.system?.attributes?.ac?.value);
            const outcome = degreeAgainst(message.rolls?.[0], ac);
            p.attacks.push({ message: message.id, outcome, target: pick.uuid, weapon: p.attacks[0].weapon, map: p.attacks[0].map });
            await postNote(`<div class="nga-note-title">${esc(p.item.name)}</div><ul class="nga-lines"><li>${esc(t("Swipe.Second", { name: nameOf(pick), total: message.rolls?.[0]?.total ?? "?", ac, result: game.i18n.localize(`PF2E.Check.Result.Degree.Attack.${outcome}`) }))}</li></ul>`, { actor });
        }
    }
    await finishSameDamage(actor, p);
    pending.delete(actor.uuid);
}

/* ---------- Double Shot with Triple Shot: two shots at −2 or three at −4 ---------- */

function p2Double(actor, slug) {
    return slug === "double-shot" && hasFeat(actor, "triple-shot");
}

async function doubleShotFirst(actor, p, spec) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const three = await DialogV2?.wait({
        window: { title: p.item.name, icon: "fa-solid fa-bow-arrow" },
        content: `<p>${esc(t("Next.TripleAsk"))}</p>`,
        buttons: [{ action: "two", label: t("Next.Two"), default: true, callback: () => false }, { action: "three", label: t("Next.Three"), callback: () => true }],
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    p.triple = !!three;
    void spec;
    // Triple Shot is the system's toggle too (it needs Double Shot's on)
    if (p.triple) {
        const feat = (actor.itemTypes?.feat ?? []).find((f) => slugOf(f) === "triple-shot");
        if (feat) await togglesOn(actor, feat).catch(() => {});
    }
}

onGM("ftrHold", async ({ actor }) => {
    const doc = fromUuidQuiet(actor);
    if (doc) gen()?.classes?.hold?.(doc);
    return true;
});
onGM("ftrRelease", async ({ actor }) => {
    const doc = fromUuidQuiet(actor);
    if (doc) gen()?.classes?.release?.(doc);
    return true;
});

async function beforeOp(op, actor, target, item) {
    if (op.selfOption) {
        // A roll option for this one Strike (Incredible Ricochet: no concealed flat check)
        await actor.createEmbeddedDocuments("Item", [{
            type: "effect", name: item.name, img: item.img,
            system: { description: { value: `<p>${esc(item.name)}</p>` }, duration: END_OF_YOUR_TURN, tokenIcon: { show: false }, rules: [{ key: "RollOption", domain: "all", option: op.selfOption }], context: effectContext(actor, tokenOf(actor)?.document, item, actor, tokenOf(actor)?.document) },
            flags: { [MOD]: { fighterOnce: true } },
        }]);
    }
    if (op.offGuardForThis && target) {
        // Parting Shot: the target is off-guard against this Strike
        await actor.createEmbeddedDocuments("Item", [{
            type: "effect",
            name: t("Effects.OffGuardThis", { name: item.name }),
            img: item.img,
            system: {
                description: { value: `<p>${esc(t("Effects.OffGuardThisText"))}</p>` },
                duration: END_OF_YOUR_TURN,
                tokenIcon: { show: false },
                rules: [{ key: "TokenMark", slug: "pnca-parting", uuid: target.uuid }, { key: "EphemeralEffect", selectors: ["strike-attack-roll"], uuid: OFF_GUARD, predicate: ["target:mark:pnca-parting"] }],
                context: effectContext(actor, tokenOf(actor)?.document, item, actor, tokenOf(actor)?.document),
            },
            flags: { [MOD]: { fighterOnce: true } },
        }]);
    }
}

/** A Strike by the fighter after a feat's card */
async function onAttack(message) {
    const actor = message.actor;
    const ctx = ctxOf(message);
    // One-attack effects (Parting Shot, Flinging Charge after its melee attack) come off once used
    const once = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.fighterOnce && (!e.flags[MOD].meleeOnly || ctx.options?.includes?.("item:melee")));
    if (once.length) await actor.deleteEmbeddedDocuments("Item", once.map((e) => e.id)).catch(() => {});

    const p = pending.get(actor.uuid);
    if (!p || p.until < Date.now()) return;
    const spec = FEATS[p.slug];
    const target = ctx.target?.token ? fromUuidQuiet(ctx.target.token) : null;
    const weapon = ctx.origin?.item?.id ?? message.item?.id ?? null;
    const map = Number.isInteger(ctx.mapIncreases) ? ctx.mapIncreases : Number((ctx.options ?? []).find((o) => o.startsWith("map:increases:"))?.split(":")[2] ?? 0);
    p.attacks.push({ message: message.id, outcome: ctx.outcome, target: target?.uuid ?? null, weapon, map });

    if (spec.many) return;
    if (spec.swipe) {
        await swipeSecond(message, p);
        return;
    }
    if (!spec.strikes) {
        pending.delete(actor.uuid);
        await riders(message, p, spec, target);
        return;
    }
    await nextStrike(message, p, spec, target);
}

/* ---------- Riders ---------- */

async function riders(message, p, spec, target) {
    const actor = message.actor;
    const outcome = ctxOf(message).outcome;
    let ops = [];
    if (HIT.includes(outcome)) ops = outcome === "criticalSuccess" && spec.crit ? spec.crit : spec.hit ?? [];
    else if (MISS.includes(outcome)) ops = spec.fail ?? [];
    ops = [...ops, ...(spec.always ?? [])];
    if (message.flags?.[MOD]?.upgraded) ops = [{ note: "Overwhelming" }, ...ops];
    const lines = [];
    for (const op of ops) {
        try {
            const line = await riderOp(op, { message, actor, target, item: p.item, outcome, p });
            if (line) lines.push(line);
        } catch (err) {
            warn(p.item?.name, err);
        }
    }
    if (lines.length) await postNote(`<div class="nga-note-title">${esc(t("Note.Title", { feat: p.item.name, result: game.i18n.localize(`PF2E.Check.Result.Degree.Attack.${outcome}`) }))}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, { actor });
}

const nameOf = (tok) => (tok?.playersCanSeeName === false && !game.user.isGM ? t("Unknown") : tok?.name ?? "");

async function riderOp(op, { message, actor, target, item, outcome, p }) {
    if (op.note) return t(`Notes.${op.note}`);
    if (op.raiseShield) {
        if (!actor.heldShield) return null;
        await (game.pf2e?.actions?.raiseAShield?.({ actors: [actor] }) ?? game.pf2e?.actions?.get?.("raise-a-shield")?.use?.({ actors: [actor] }));
        return t("Lines.RaisedShield");
    }
    if (op.cond) {
        const who = op.on === "self" ? tokenOf(actor)?.document ?? tokenOf(actor) : target;
        if (!who?.actor) return null;
        const label = await asGM({ action: "ftrCondition", token: who.uuid, slug: op.cond, value: op.value ?? null, duration: op.dur ?? null, origin: (op.theirTurn ? who.actor : actor).uuid, item: item?.uuid ?? null, source: item?.name ?? "" });
        return label ? t("Lines.Gets", { name: nameOf(who), what: label }) : null;
    }
    if (!target?.actor) return null;
    if (op.shatter) {
        // Off-guard while frightened; it comes off when frightened does
        if (!target.actor.hasCondition?.("frightened")) return null;
        await asGM({ action: "ftrShatter", token: target.uuid, origin: actor.uuid, item: item?.uuid ?? null });
        return t("Lines.Shatter", { name: nameOf(target) });
    }
    if (op.grounded) {
        await asGM({ action: "ftrEffect", token: target.uuid, origin: actor.uuid, item: item?.uuid ?? null, data: { name: t("Effects.Grounded"), system: { description: { value: `<p>${esc(t("Effects.GroundedText"))}</p>` }, duration: END_OF_YOUR_NEXT_TURN } } });
        return t("Lines.Grounded", { name: nameOf(target) });
    }
    if (op.nextMelee) {
        // Flinging Charge: off-guard against your next melee attack against it this turn
        await actor.createEmbeddedDocuments("Item", [{
            type: "effect", name: t("Effects.NextMelee", { name: nameOf(target) }), img: item?.img,
            system: { description: { value: `<p>${esc(t("Effects.NextMeleeText"))}</p>` }, duration: END_OF_YOUR_TURN, tokenIcon: { show: false }, rules: [{ key: "TokenMark", slug: "pnca-flinging", uuid: target.uuid }, { key: "EphemeralEffect", selectors: ["strike-attack-roll"], uuid: OFF_GUARD, predicate: ["item:melee", "target:mark:pnca-flinging"] }], context: effectContext(actor, tokenOf(actor)?.document, item, actor, tokenOf(actor)?.document) },
            flags: { [MOD]: { fighterOnce: true, meleeOnly: true } },
        }]);
        return t("Lines.NextMelee", { name: nameOf(target) });
    }
    if (op.nextAlly) {
        await asGM({ action: "ftrNextAlly", target: target.uuid, origin: actor.uuid, item: item?.uuid ?? null, uuid: EFFECTS[op.nextAlly], bonus: op.bonus });
        return t("Lines.NextAlly", { name: nameOf(target), n: op.bonus });
    }
    if (op.save) {
        const card = game.messages.get(p.card);
        if (card) await asGM({ action: "ftrStartSave", message: card.id, token: target.uuid, slug: p.slug });
        return t("Lines.Saves", { name: nameOf(target) });
    }
    if (op.damage) {
        const formula = failureDamage(op.damage, message, actor);
        if (!formula) return null;
        const total = await asGM({ action: "ftrDamage", token: target.uuid, formula, message: message.id, origin: actor.uuid });
        return total ? t("Lines.Damage", { name: nameOf(target), n: total }) : null;
    }
    if (op.offer) return offer(op, { message, actor, target, item, outcome });
    return null;
}

/** The weapon behind an attack roll */
function weaponOf(message) {
    const ctx = ctxOf(message);
    const actor = message.actor;
    const id = ctx?.origin?.item?.id ?? message.item?.id;
    return actor?.items?.get?.(id) ?? message.item ?? null;
}

/** Damage for a failure effect, as a formula */
export function failureDamage(kind, message, actor) {
    const weapon = weaponOf(message);
    const dmg = weapon?.system?.damage ?? {};
    const dice = Number(dmg.dice ?? 1) || 1;
    const die = dmg.die ?? "d6";
    const type = dmg.damageType ?? "bludgeoning";
    const twoHanded = (weapon?.system?.equipped?.handsHeld ?? 1) >= 2;
    if (kind === "diceCount") return `${dice + (twoHanded ? 2 : 0)}[${type}]`;
    if (kind === "weaponDie") return `${(actor?.level ?? 1) >= 18 ? 2 : 1}${die}[${type}]`;
    if (kind === "noDice") {
        // Everything a hit would deal except dice: the Strike's damage modifiers
        const strike = (actor?.system?.actions ?? []).find((a) => a.item?.id === weapon?.id);
        const mods = (strike?.damageModifiers ?? strike?._damageModifiers ?? []).filter?.((m) => m.enabled !== false) ?? [];
        const flat = mods.reduce((n, m) => n + (Number(m.modifier) || 0), 0) || Number(actor?.system?.abilities?.str?.mod ?? 0);
        return flat > 0 ? `${flat}[${type}]` : null;
    }
    return null;
}

/** A Shove, pull, Reposition, Trip or Disarm the feat allows: asked, applied, and the player moves the token */
async function offer(op, { message, actor, target, item, outcome }) {
    const crit = outcome === "criticalSuccess";
    if (op.flingingOnly && !hasFeat(actor, "flinging-shove")) return null;
    if (["shove", "pull", "reposition"].includes(op.offer) && !sizeOk(actor, target, op.offer === "shove" && hasFeat(actor, "powerful-shove") ? 2 : 0)) return null;
    let feet = op.feet;
    if (op.offer === "shove") {
        const flinging = hasFeat(actor, "flinging-shove");
        feet = MISS.includes(outcome) ? 5 : flinging ? (crit ? 20 : 10) : (crit ? 10 : 5);
    }
    if (op.offer === "reposition" && !feet) feet = crit ? 10 : 5;
    if (op.offer === "trip" && hasFeat(actor, "crashing-slam")) {
        // Crashing Slam: the Trip is a critical success without a roll
        await asGM({ action: "ftrCondition", token: target.uuid, slug: "prone", origin: actor.uuid, item: item?.uuid ?? null, source: item?.name ?? "" });
        const weapon = weaponOf(message);
        const twoHanded = (weapon?.system?.equipped?.handsHeld ?? 1) >= 2;
        const total = await asGM({ action: "ftrDamage", token: target.uuid, formula: `1${twoHanded ? weapon?.system?.damage?.die ?? "d6" : "d6"}[bludgeoning]`, message: message.id, origin: actor.uuid });
        return t("Lines.CrashingSlam", { name: nameOf(target), n: total ?? 0 });
    }
    const label = t(`Offer.${op.offer}`, { name: nameOf(target), feet: feet ?? 5 });
    const yes = await confirm(t("Offer.Title", { feat: item?.name ?? "" }), label);
    if (!yes) return null;
    if (op.offer === "trip") {
        // Slam Down: the Trip is rolled (the system applies its result)
        const action = game.pf2e?.actions?.get?.("trip");
        if (action?.use) await action.use({ actors: [actor] });
        else await game.pf2e?.actions?.trip?.({ actors: [actor] });
        return null;
    }
    if (op.offer === "disarm") {
        if (crit) return t("Lines.DisarmCrit", { name: nameOf(target) });
        await asGM({ action: "ftrEffect", token: target.uuid, origin: actor.uuid, item: item?.uuid ?? null, data: { name: t("Effects.Disarmed"), system: { description: { value: `<p>${esc(t("Effects.DisarmedText"))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [{ key: "FlatModifier", selector: "attack", type: "circumstance", value: -2, slug: "pnca-disarmed" }] } }, theirTurn: true });
        return t("Lines.Disarm", { name: nameOf(target) });
    }
    return t(`Lines.Move.${op.offer}`, { name: nameOf(target), feet });
}

function sizeOk(actor, target, larger = 0) {
    const sizes = ["tiny", "sm", "med", "lg", "huge", "grg"];
    const a = sizes.indexOf(actor?.size ?? actor?.system?.traits?.size?.value ?? "med");
    const b = sizes.indexOf(target?.actor?.size ?? target?.actor?.system?.traits?.size?.value ?? "med");
    return a < 0 || b < 0 || b <= a + larger;
}

async function confirm(title, question) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return false;
    const answer = await DialogV2.wait({
        window: { title, icon: "fa-solid fa-swords" },
        content: `<p>${esc(question)}</p>`,
        buttons: [{ action: "yes", label: t("Offer.Yes"), default: true, callback: () => true }, { action: "no", label: t("Offer.No"), callback: () => false }],
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    return !!answer;
}

/* ---------- The GM's side ---------- */

onGM("ftrCondition", async ({ token, slug, value, duration, origin, item, source }) => {
    const tok = fromUuidQuiet(token);
    const originActor = fromUuidQuiet(origin);
    if (!tok?.actor) return null;
    const condition = game.pf2e?.ConditionManager?.getCondition?.(slug);
    return addCondition({ actor: tok.actor, token: tok, item: fromUuidQuiet(item), sourceName: source, origin: originActor, originToken: tokenOf(originActor)?.document, slug, uuid: conditionUuid(slug), name: condition?.name ?? slug, img: condition?.img, value, duration });
});

onGM("ftrEffect", async ({ token, origin, item, data, theirTurn }) => {
    const tok = fromUuidQuiet(token);
    const originActor = theirTurn ? tok?.actor : fromUuidQuiet(origin);
    if (!tok?.actor) return false;
    const itemDoc = fromUuidQuiet(item);
    await tok.actor.createEmbeddedDocuments("Item", [{
        type: "effect", img: itemDoc?.img ?? "icons/svg/aura.svg", ...data,
        system: { tokenIcon: { show: true }, rules: [], ...data.system, context: effectContext(originActor, tokenOf(originActor)?.document, itemDoc, tok.actor, tok) },
        flags: { [MOD]: { fighter: true } },
    }]).catch((err) => warn("Fighter effect", err));
    return true;
});

onGM("ftrShatter", async ({ token, origin, item }) => {
    const tok = fromUuidQuiet(token);
    const originActor = fromUuidQuiet(origin);
    if (!tok?.actor) return false;
    const itemDoc = fromUuidQuiet(item);
    await tok.actor.createEmbeddedDocuments("Item", [{
        type: "effect", name: t("Effects.Shatter"), img: itemDoc?.img ?? "icons/svg/aura.svg",
        system: { description: { value: `<p>${esc(t("Effects.ShatterText"))}</p>` }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, tokenIcon: { show: true }, rules: [{ key: "GrantItem", uuid: OFF_GUARD }], context: effectContext(originActor, tokenOf(originActor)?.document, itemDoc, tok.actor, tok) },
        flags: { [MOD]: { shatterDefenses: true } },
    }]).catch((err) => warn("Shatter Defenses", err));
    return true;
});

onGM("ftrDamage", async ({ token, formula, message, origin }) => {
    const tok = fromUuidQuiet(token);
    const DamageRoll = damageRollClass();
    if (!tok?.actor || !DamageRoll) return 0;
    const roll = await new DamageRoll(formula).evaluate();
    const originActor = fromUuidQuiet(origin);
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: originActor }), flavor: `<strong>${esc(t("DamageFlavor"))}</strong>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    await applyRoll(roll, tok, { message: game.messages.get(message) ?? null, origin: originActor });
    return Math.floor(roll.total);
});

/** Assisting Shot: on every ally, marked on the target; the first ally to attack it uses it, the rest come off */
onGM("ftrNextAlly", async ({ target, origin, item, uuid, bonus }) => {
    const tok = fromUuidQuiet(target);
    const originActor = fromUuidQuiet(origin);
    const doc = await fromUuid(uuid).catch(() => null);
    if (!tok || !originActor || !doc) return 0;
    let count = 0;
    for (const other of canvas?.scene?.tokens ?? []) {
        const a = other.actor;
        if (!a || a === originActor || isEnemyOf(originActor, a) || (a.alliance && a.alliance !== originActor.alliance)) continue;
        const source = doc.toObject();
        source.system.rules = [{ key: "TokenMark", slug: "pnca-next-attack", uuid: tok.uuid }, ...(source.system.rules ?? []).map((r) => (r.key === "FlatModifier" ? { ...r, predicate: [...(r.predicate ?? []), "target:mark:pnca-next-attack"] } : r))];
        foundry.utils.setProperty(source, "flags.system.rulesSelections.bonus", bonus);
        foundry.utils.setProperty(source, `flags.${MOD}.nextAttack`, tok.uuid);
        foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
        source.system.duration = START_OF_YOUR_NEXT_TURN;
        source.system.context = effectContext(originActor, tokenOf(originActor)?.document, fromUuidQuiet(item), a, other);
        await a.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Assisting Shot", err));
        count++;
    }
    return count;
});

/* ---------- Dazing Blow's save, on the feat's card ---------- */

function classDC(actor) {
    try {
        return actor?.getStatistic?.("fighter")?.dc?.value ?? actor?.getStatistic?.("class")?.dc?.value ?? actor?.system?.attributes?.classDC?.value ?? null;
    } catch {
        return actor?.system?.attributes?.classDC?.value ?? null;
    }
}

onGM("ftrStartSave", async ({ message, token, slug }) => {
    const msg = game.messages.get(message);
    const spec = FEATS[slug];
    const save = spec?.hit?.find((op) => op.save)?.save;
    if (!msg || !save) return false;
    const dc = classDC(msg.actor ?? msg.item?.actor);
    if (!Number.isFinite(dc)) return false;
    await msg.update({
        [`flags.${GEN}.saveRequests`]: [{ statistic: save.stat, basic: false, dc, itemUuid: msg.item?.uuid ?? null }],
        [`flags.${GEN}.targets`]: [token],
        [`flags.${MOD}.ftrSave`]: { slug, started: true },
    });
    return true;
});

/** The GM: the save is in, so its result is applied */
export async function onUpdateGM(message) {
    if (!isActiveGM()) return;
    const data = message.flags?.[MOD]?.ftrSave;
    if (!data?.started || data.done) return;
    const tokens = (message.flags?.[GEN]?.targets ?? []).map(fromUuidQuiet).filter(Boolean);
    const saves = tokens.map((tok) => ({ tok, save: engine()?.saveFor?.(message, tok) ?? null }));
    if (!saves.length || saves.some((s) => !(s.save?.outcome ?? s.save?.success))) return;
    await message.update({ [`flags.${MOD}.ftrSave.done`]: true });
    const save = FEATS[data.slug]?.hit?.find((op) => op.save)?.save;
    const actor = message.actor ?? message.item?.actor;
    const lines = [];
    for (const { tok, save: s } of saves) {
        const applied = [];
        for (const r of save.results[s.outcome ?? s.success] ?? []) {
            const condition = game.pf2e?.ConditionManager?.getCondition?.(r.slug);
            applied.push(await addCondition({ actor: tok.actor, token: tok, item: message.item, sourceName: message.item?.name ?? "", degree: s.outcome ?? s.success, origin: actor, originToken: tokenOf(actor)?.document, slug: r.slug, uuid: conditionUuid(r.slug), name: condition?.name ?? r.slug, img: condition?.img, value: r.value ?? null, duration: null }).catch(() => null));
        }
        lines.push(`<li>${esc(tok.playersCanSeeName === false ? t("Unknown") : tok.name)}: ${esc(applied.filter(Boolean).join(", ") || t("Lines.Nothing"))}</li>`);
    }
    await postNote(`<div class="nga-note-title">${esc(message.item?.name ?? "")}</div><ul class="nga-lines">${lines.join("")}</ul>`, { actor });
}

/* -------------------------------------------- */
/*  Two- and three-Strike feats                 */
/* -------------------------------------------- */

function strikesOf(actor, kind) {
    const all = (actor?.system?.actions ?? []).filter((a) => a.type === "strike" && a.ready !== false && a.variants?.length);
    const ranged = (a) => !!(a.item?.isRanged || a.item?.isThrown || a.options?.includes?.("ranged"));
    if (kind === "melee") return all.filter((a) => !ranged(a) || a.item?.isMelee);
    if (kind === "ranged") return all.filter(ranged);
    return all;
}

/** After each Strike of a multi-Strike feat: offer the next, or finish */
async function nextStrike(message, p, spec, target) {
    const actor = message.actor;
    const made = p.attacks.length;
    const total = spec.strikes + (p.triple ? 1 : 0);
    const first = p.attacks[0];
    if (spec.onlyIfHit && made === 1 && !HIT.includes(first.outcome)) return finishMulti(actor, p, spec);
    if (made >= total) return finishMulti(actor, p, spec);
    // Which weapons can make the next Strike
    let options = strikesOf(actor, spec.kind);
    const used = new Set(p.attacks.map((a) => a.weapon));
    if (spec.otherWeapon) options = options.filter((s) => !used.has(s.item?.id));
    if (spec.sameWeapon) options = options.filter((s) => s.item?.id === first.weapon);
    const map = Math.min(2, first.map + (spec.mapPlan ? spec.mapPlan[made] ?? 0 : spec.mapStep ? made : 0));
    const extraOptions = spec.option && (spec.optionOn === "all" || made >= 1) ? [spec.option] : [];
    if (p.triple) extraOptions.push("triple-shot");
    if (!options.length) return finishMulti(actor, p, spec);
    const hint = spec.otherTarget ? (spec.near ? t("Next.Near", { feet: spec.near, name: nameOf(target) }) : p.triple ? t("Next.AnyTarget") : t("Next.OtherTarget")) : spec.sameTarget ? t("Next.SameTarget", { name: nameOf(target) }) : "";
    const label = t("Next.Title", { feat: p.item.name, n: made + 1 });
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const choice = await DialogV2?.wait({
        window: { title: label, icon: "fa-solid fa-swords" },
        content: `<p>${esc(t("Next.Intro", { feat: p.item.name }))}</p>${hint ? `<p class="nga-muted">${esc(hint)}</p>` : ""}`,
        buttons: [
            ...options.slice(0, 4).map((s, i) => ({ action: `s${i}`, label: `${s.label ?? s.item?.name} ${s.variants[map]?.label?.match(/[+−-]\d+/)?.[0] ?? ""}`.trim(), default: i === 0, callback: () => s })),
            { action: "none", label: t("Next.Done"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!choice) return finishMulti(actor, p, spec);
    // Double Slice and Quick Reversal stay on the same target; the system's target is used for the rest
    if (spec.sameTarget && target?.object) {
        try {
            target.object.setTarget(true, { releaseOthers: true, groupSelection: false });
        } catch {
            /* the map isn't open */
        }
    }
    p.until = Date.now() + WINDOW;
    await choice.variants[map].roll({ event: new MouseEvent("click"), options: extraOptions });
}

/** All the Strikes are made: Double Slice's hits become one damage roll, applied once */
async function finishMulti(actor, p, spec) {
    pending.delete(actor.uuid);
    setTimeout(() => togglesOff(actor).catch(() => {}), 3000);
    if (!spec.combine) return;
    gen()?.classes?.release?.(actor);
    await asGM({ action: "ftrRelease", actor: actor.uuid });
    const hits = p.attacks.filter((a) => HIT.includes(a.outcome));
    const target = fromUuidQuiet(hits[0]?.target ?? p.attacks[0]?.target);
    if (!hits.length || !target) return;
    const parts = [];
    for (const hit of hits) {
        const strike = (actor.system?.actions ?? []).find((a) => a.type === "strike" && a.item?.id === hit.weapon);
        const method = hit.outcome === "criticalSuccess" ? "critical" : "damage";
        const formula = await Promise.resolve(strike?.[method]?.({ getFormula: true, target: target.object ?? null, mapIncreases: hit.map, checkContext: game.messages.get(hit.message)?.flags?.pf2e?.context ?? null })).catch(() => null);
        if (formula) parts.push(String(formula).replace(/^\{|\}$/g, ""));
    }
    if (!parts.length) return;
    await asGM({ action: "ftrCombined", actor: actor.uuid, token: target.uuid, formula: `{${parts.join(",")}}`, item: p.item?.uuid ?? null, name: p.item?.name ?? "", count: hits.length });
}

onGM("ftrCombined", async ({ actor, token, formula, name, count }) => {
    const tok = fromUuidQuiet(token);
    const attacker = fromUuidQuiet(actor);
    const DamageRoll = damageRollClass();
    if (!tok?.actor || !DamageRoll) return 0;
    const roll = await new DamageRoll(formula).evaluate();
    const message = await roll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: attacker }),
        flavor: `<strong>${esc(t("Combined", { feat: name, n: count }))}</strong>`,
        flags: { [MOD]: { display: true, combined: true }, [GEN]: { rowTargets: [tok.uuid] } },
    }).catch(() => null);
    await applyRoll(roll, tok, { message, origin: attacker });
    return Math.floor(roll.total);
});

/* -------------------------------------------- */
/*  Passives                                    */
/* -------------------------------------------- */

/** Disorienting Opening: a Reactive Strike (an attack made outside the fighter's own turn) that hits leaves the target off-guard */
async function passiveOnAttack(message) {
    if (!on("ftrPassives")) return;
    const actor = message.actor;
    const ctx = ctxOf(message);
    if (!hasFeat(actor, "disorienting-opening") || !HIT.includes(ctx.outcome) || !ctx.target?.token) return;
    const combat = game.combat;
    const reactive = (ctx.options ?? []).includes("reactive-strike") || (combat?.started && combat.combatant?.actor !== actor);
    if (!reactive) return;
    const target = fromUuidQuiet(ctx.target.token);
    const label = await asGM({ action: "ftrCondition", token: ctx.target.token, slug: "off-guard", duration: START_OF_YOUR_NEXT_TURN, origin: actor.uuid, item: null, source: t("DisorientingOpening") });
    if (label) await postNote(`<div class="nga-note-title">${esc(t("DisorientingOpening"))}</div><ul class="nga-lines"><li>${esc(t("Lines.Gets", { name: nameOf(target), what: label }))}</li></ul>`, { actor });
}

/** Resounding Bravery: a critical success on a Will save against a foe's ability */
async function resoundingBravery(message) {
    const actor = message.actor;
    const ctx = ctxOf(message);
    if (!hasFeat(actor, "resounding-bravery") || ctx.outcome !== "criticalSuccess") return;
    const statistic = ctx.statistic ?? ctx.domains?.find?.((d) => ["fortitude", "reflex", "will"].includes(d));
    if (statistic !== "will" && !(ctx.domains ?? []).includes("will")) return;
    const options = ctx.options ?? [];
    const originActor = fromUuidQuiet(ctx.origin?.actor) ?? null;
    if (originActor && !isEnemyOf(actor, originActor)) return;
    const fear = options.some((o) => o === "fear" || o.endsWith(":trait:fear"));
    const doc = await fromUuid(EFFECTS.resoundingBravery).catch(() => null);
    if (!doc) return;
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === doc.uuid);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const source = doc.toObject();
    foundry.utils.setProperty(source, "flags.system.rulesSelections.bonus", fear ? 2 : 1);
    foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
    source.system.context = effectContext(actor, tokenOf(actor)?.document, null, actor, tokenOf(actor)?.document);
    await actor.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Resounding Bravery", err));
}

/** Bravery: frightened is 1 lower whenever the fighter gains it (any client, before the change is made) */
export function onPreCreateItem(item, data) {
    if (!on("ftrPassives") || item.type !== "condition" || slugOf(item) !== "frightened") return;
    const actor = item.parent;
    if (!actor || !(actor.items ?? []).some((i) => slugOf(i) === "bravery")) return;
    const value = Number(data?.system?.value?.value ?? item.system?.value?.value ?? 1);
    if (value <= 1) return false;
    item.updateSource({ "system.value.value": value - 1 });
}

export function onPreUpdateItem(item, changes) {
    if (!on("ftrPassives") || item.type !== "condition" || slugOf(item) !== "frightened") return;
    const actor = item.parent;
    if (!actor || !(actor.items ?? []).some((i) => slugOf(i) === "bravery")) return;
    const next = foundry.utils.getProperty(changes, "system.value.value");
    const now = item.system?.value?.value ?? 0;
    if (typeof next === "number" && next > now) foundry.utils.setProperty(changes, "system.value.value", Math.max(now, next - 1));
}

/** Shatter Defenses: off-guard ends with frightened (GM) */
export async function onDeleteItem(item) {
    if (!isActiveGM() || item.type !== "condition" || slugOf(item) !== "frightened") return;
    const actor = item.parent;
    const effects = (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.shatterDefenses);
    if (effects.length) await actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => {});
}

/* ---------- Combat Flexibility ---------- */

/** How many feats, and their highest levels: Combat Flexibility, Improved Flexibility, Ultimate Flexibility */
export function flexibilitySlots(actor) {
    const has = (slug) => (actor?.items ?? []).some((i) => slugOf(i) === slug);
    if (!has("combat-flexibility")) return [];
    if (has("ultimate-flexibility")) return [8, 14, 18];
    if (has("improved-flexibility")) return [8, 14];
    return [8];
}

/** Rest for the Night (the client that ran it): the fighter's player picks today's feats */
export async function onRest(actor) {
    if (!on("ftrFlexibility") || !flexibilitySlots(actor).length) return;
    await askOwner(actor, { kind: "ftrFlexibility", actor: actor.uuid }, 600_000).catch(() => null);
}
onAsk("ftrFlexibility", async ({ actor }) => {
    const doc = await fromUuid(actor).catch(() => null);
    return doc ? pickFlexibility(doc) : false;
});

export async function pickFlexibility(actor) {
    const slots = flexibilitySlots(actor).filter((lvl) => lvl <= Math.max(1, actor.level ?? 1));
    if (!slots.length) return false;
    const pack = game.packs?.get("pf2e.feats-srd");
    const index = pack ? await pack.getIndex({ fields: ["system.level.value", "system.traits.value", "system.slug"] }) : [];
    const owned = new Set((actor.itemTypes?.feat ?? []).filter((f) => !f.flags?.[MOD]?.flexibility).map((f) => slugOf(f)));
    const fighterFeats = [...index].filter((e) => (e.system?.traits?.value ?? []).includes("fighter") && !owned.has(e.system?.slug ?? sluggify(e.name)))
        .sort((a, b) => (a.system.level.value - b.system.level.value) || a.name.localeCompare(b.name));
    const current = (actor.itemTypes?.feat ?? []).filter((f) => f.flags?.[MOD]?.flexibility);
    const selects = slots.map((max, i) => {
        const opts = fighterFeats.filter((e) => e.system.level.value <= max && e.system.level.value <= (actor.level ?? 1))
            .map((e) => `<option value="${esc(e.uuid ?? `Compendium.pf2e.feats-srd.Item.${e._id}`)}"${current[i] && current[i].name === e.name ? " selected" : ""}>${esc(`${e.name} (${e.system.level.value})`)}</option>`).join("");
        return `<div class="form-group"><label>${esc(t("Flex.Slot", { n: max }))}</label><select name="feat${i}"><option value="">${esc(t("Flex.None"))}</option>${opts}</select></div>`;
    }).join("");
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return false;
    const picked = await DialogV2.wait({
        window: { title: t("Flex.Title", { name: actor.name }), icon: "fa-solid fa-swords" },
        content: `<p>${esc(t("Flex.Intro"))}</p>${selects}`,
        buttons: [
            { action: "save", label: t("Flex.Save"), default: true, callback: (_e, button) => slots.map((_m, i) => button.form.querySelector(`[name="feat${i}"]`)?.value).filter(Boolean) },
            { action: "cancel", label: t("Flex.Keep"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!picked) return false;
    if (current.length) await actor.deleteEmbeddedDocuments("Item", current.map((f) => f.id));
    const sources = [];
    for (const uuid of picked) {
        const doc = await fromUuid(uuid).catch(() => null);
        if (!doc) continue;
        const source = doc.toObject();
        foundry.utils.setProperty(source, `flags.${MOD}.flexibility`, true);
        foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
        delete source._id;
        sources.push(source);
    }
    if (sources.length) await actor.createEmbeddedDocuments("Item", sources);
    await postNote(`<div class="nga-note-title">${esc(t("Flex.Posted", { name: actor.name }))}</div><ul class="nga-lines">${sources.map((s) => `<li>${esc(s.name)}</li>`).join("")}</ul>`, { actor });
    return true;
}

export const _test = { pending, riders, nextStrike, finishMulti, failureDamage, sizeOk, flexibilitySlots };
