/**
 * Necromancer: the rest of the rules that a prompt or a little bookkeeping makes easier.
 *
 * - Areas: Zombie Horde (difficult terrain, damage at the start of turns, thralls feeding it), Flesh Tsunami (greater
 *   difficult terrain, grasping limbs), Blossoming Gore (thorns, drained, new thralls), Blood Pool.
 * - Spellshapes: Vampiric Spell (temporary HP), Infuse Void (Focus Point), Overburdening Spell (the effect).
 * - Consume Thrall's Focus Point only for a grave spell.
 * - Life Tap's healing, Recurring Nightmare's fear, Living Graveyard (prone, five thralls, thralls when it Strides),
 *   Perfected Thrall's critical hits.
 * - Feats: Bone Burst, Final Spite, Poison Drinker, Corrupted Ground, Hallowed Earth, Ectoplasmic Aura.
 * - Summoned undead (Conjurer of Corpses) and an undead familiar count as thralls.
 */

import {
    MOD, TOOLBELT, setting, t, log, warn, isActiveGM, esc, onAsk, onGM, askOwner, asGM, postNote, roundKey, isEnemyOf,
    isPlayerCreature, promptSave, rollSaveQuietly, rollAndApply, addCondition, conditionUuid, addEffectFromUuid,
    confirmDialog, choose, storedSaves, afterDamageHandlers,
} from "./core.js";
import {
    slugOf, hasFeat, thrallsOf, thrallInfoOf, destroyThrall, destroyHandlers, deathHandlers, createdHandlers,
    createThrallsAt, placeThralls, thrallArt, grimFascinationOf, casterSpellStats, spellOf, isSpellCastMessage,
    rectsOverlap, SIZE_SQUARES,
} from "./necromancer.js";
import { feetApart, pickThrall, clickToken } from "./grave.js";

const SPELL_MOD = "pf2e-spell-auto-apply";
const EFFECTS = {
    overburdening: "Compendium.pf2e.feat-effects.Item.RT4mBRa3UlnALH3O",
};
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

const on = () => {
    try {
        return !!setting("enabled") && !!setting("necThralls");
    } catch {
        return false;
    }
};

function gridSizeOf(scene = canvas?.scene) {
    return canvas?.grid?.size ?? scene?.grid?.size ?? 100;
}
function feetToPx(feet, scene = canvas?.scene) {
    return (feet / (scene?.grid?.distance ?? canvas?.scene?.grid?.distance ?? 5)) * gridSizeOf(scene);
}
function centerOf(doc) {
    const size = gridSizeOf(doc?.parent);
    return { x: doc.x + ((doc.width ?? 1) * size) / 2, y: doc.y + ((doc.height ?? 1) * size) / 2 };
}
function tokenOfActor(actor) {
    return actor?.token ?? actor?.getActiveTokens?.(false, true)?.[0] ?? null;
}
function degreeName(degree) {
    const key = DEGREES[degree];
    return key ? t(`Grave.Degree.${key}`) : "—";
}
function spellAutomation() {
    const mod = game.modules?.get?.(SPELL_MOD);
    return mod?.active ? mod.api ?? null : null;
}

/** A save for this token: players roll it, NPCs are rolled; resolves to 0-3 or null */
async function rollSave(tok, statistic, dc, extraRollOptions = []) {
    if (isPlayerCreature(tok.actor)) return promptSave(tok, { saveType: statistic, dc, extraRollOptions });
    const stored = await rollSaveQuietly({ token: tok, statistic, dc, secret: true, extraRollOptions });
    const deg = DEGREES.indexOf(stored?.success ?? "");
    return deg < 0 ? null : deg;
}

async function healActor(actor, amount) {
    const hp = actor?.system?.attributes?.hp;
    if (!hp || amount <= 0) return 0;
    const gained = Math.max(0, Math.min(amount, (hp.max ?? 0) - (hp.value ?? 0)));
    if (gained) await actor.update({ "system.attributes.hp.value": hp.value + gained });
    return gained;
}
onGM("necHeal2", async ({ actor, amount }) => {
    const doc = await fromUuid(actor);
    return doc ? healActor(doc, amount) : 0;
});
async function heal(actor, amount) {
    if (actor?.isOwner || isActiveGM()) return healActor(actor, amount);
    return (await asGM({ action: "necHeal2", actor: actor.uuid, amount })) ?? 0;
}

async function gainTempHP(actor, value) {
    const hp = actor?.system?.attributes?.hp;
    if (!hp || value <= 0) return 0;
    if ((hp.temp ?? 0) >= value) return 0;
    await actor.update({ "system.attributes.hp.temp": value });
    return value;
}

async function changeFocus(actor, delta, { full = false } = {}) {
    const focus = actor?.system?.resources?.focus;
    if (!focus) return 0;
    const max = focus.max ?? 0;
    const value = focus.value ?? 0;
    const next = full ? max : Math.max(0, Math.min(max, value + delta));
    if (next !== value) await actor.update({ "system.resources.focus.value": next });
    return next - value;
}

/* -------------------------------------------- */
/*  Shapes and regions                          */
/* -------------------------------------------- */

/** Is a point inside a stored region shape (circle/emanation, cone, line, rectangle)? */
export function shapeHas(shape, p) {
    if (!shape) return false;
    const dx = p.x - shape.x;
    const dy = p.y - shape.y;
    switch (shape.type) {
        case "rectangle":
            return p.x >= shape.x && p.x <= shape.x + shape.width && p.y >= shape.y && p.y <= shape.y + shape.height;
        case "cone": {
            const dist = Math.hypot(dx, dy);
            if (dist > shape.radius + 1) return false;
            if (dist < 1) return true;
            let diff = (Math.atan2(dy, dx) * 180) / Math.PI - (shape.rotation ?? 0);
            diff = ((diff + 540) % 360) - 180;
            return Math.abs(diff) <= (shape.angle ?? 90) / 2 + 0.5;
        }
        case "line": {
            const a = ((shape.rotation ?? 0) * Math.PI) / 180;
            const along = dx * Math.cos(a) + dy * Math.sin(a);
            const across = -dx * Math.sin(a) + dy * Math.cos(a);
            return along >= 0 && along <= shape.length && Math.abs(across) <= (shape.width ?? 0) / 2;
        }
        case "emanation": {
            const size = gridSizeOf();
            const b = shape.base ?? { x: shape.x, y: shape.y, width: 1, height: 1 };
            const cx = Math.max(b.x, Math.min(p.x, b.x + (b.width ?? 1) * size));
            const cy = Math.max(b.y, Math.min(p.y, b.y + (b.height ?? 1) * size));
            return Math.hypot(p.x - cx, p.y - cy) <= shape.radius + 1;
        }
        default:
            return Math.hypot(dx, dy) <= (shape.radius ?? 0) + 1;
    }
}

function regionHasToken(region, tok) {
    const shape = region.flags?.[MOD]?.necro?.shape ?? region.shapes?.[0];
    return shapeHas(shape, centerOf(tok));
}

/** Our necromancer regions on a scene, of one kind */
function necroRegions(scene, kind = null) {
    return [...(scene?.regions ?? [])].filter((r) => {
        const n = r.flags?.[MOD]?.necro;
        return n && (!kind || n.kind === kind);
    });
}

function difficultBehavior(name, level) {
    const actions = Object.keys(CONFIG.Token?.movement?.actions ?? { walk: 1, crawl: 1, climb: 1, swim: 1, burrow: 1 }).filter((a) => !["fly", "blink", "displace"].includes(a));
    return { type: "modifyMovementCost", name, system: { difficulties: Object.fromEntries(actions.map((a) => [a, level])) } };
}

/** GM creates a region for a necromancer effect (expires after `seconds` of game time) */
onGM("necRegion", async ({ sceneId, data }) => {
    const scene = game.scenes.get(sceneId);
    if (!scene) return null;
    const [region] = await scene.createEmbeddedDocuments("Region", [data]);
    return region?.id ?? null;
});
async function createNecroRegion(scene, { name, shape, kind, caster, color = "#6b1d1d", difficult = 0, seconds = 60, extra = {} }) {
    const data = {
        name,
        shapes: [shape],
        color,
        highlightMode: "coverage",
        visibility: CONST.REGION_VISIBILITY?.ALWAYS ?? 2,
        behaviors: difficult ? [difficultBehavior(name, difficult)] : [],
        flags: {
            [TOOLBELT]: { targetHelper: { skip: true } },
            [MOD]: { necro: { kind, caster: caster.uuid, shape, ...extra }, expires: seconds ? (game.time?.worldTime ?? 0) + seconds : null },
        },
    };
    return asGM({ action: "necRegion", sceneId: scene.id, data });
}

/** Place an area with Spell Automation's picker from an origin (a token-like space); null if it isn't there */
async function placeShape(spec, origin, name) {
    const api = spellAutomation();
    if (!api?.placeAreaShape) {
        ui.notifications.warn(t("GraveMore.NeedSpellAutomation", { name }));
        return null;
    }
    return api.placeAreaShape(spec, origin, name);
}

/* -------------------------------------------- */
/*  Grave spells with areas                     */
/* -------------------------------------------- */

/** After a spell that used a thrall: the areas Spell Automation can't place on its own */
async function afterThrallSpellAreas(message, plan) {
    const caster = message.actor;
    const spell = spellOf(message);
    if (!caster || !spell || !plan?.origin) return;
    const scene = canvas.scene;
    const stats = casterSpellStats(caster, spell);
    const rank = Number(plan.rank ?? spell.rank ?? 1);
    if (plan.slug === "flesh-tsunami") {
        const shape = await placeShape({ type: "cone", distance: 60, width: 5, range: null }, plan.origin, spell.name);
        if (!shape) return;
        await createNecroRegion(scene, { name: spell.name, shape, kind: "flesh-tsunami", caster, difficult: 3, seconds: 60, color: "#7a2e2e" });
        const inside = (tok) => shapeHas(shape, centerOf(tok));
        const second = thrallsOf(caster, scene).find((tok) => tok.uuid !== plan.tokenUuid && inside(tok));
        if (second && (await confirmDialog({ title: spell.name, content: t("GraveMore.TsunamiAsk") }))) {
            await destroyThrall(second, "caster");
            const enemies = [...(scene.tokens ?? [])].filter((tok) => tok.actor && !thrallInfoOf(tok) && isEnemyOf(caster, tok.actor) && inside(tok));
            await asGM({ action: "necSaves", caster: caster.uuid, tokens: enemies.map((e) => e.uuid), statistic: "fortitude", dc: stats.dc, kind: "tsunami", options: ["inflicts:immobilized"] });
        }
    } else if (plan.slug === "blossoming-gore") {
        // a 20-foot burst centred on a corner of the thrall's space
        const shape = await placeShape({ type: "burst", distance: 20, width: 5, range: 1 }, plan.origin, spell.name);
        if (!shape) return;
        const bleed = 10 + 2 * Math.max(0, rank - 5);
        await createNecroRegion(scene, { name: spell.name, shape, kind: "blossoming-gore", caster, seconds: 60, color: "#a3152d", extra: { bleed, dc: stats.dc } });
        // creatures already in it when it appears don't "enter"; they take it when their turn starts
    }
}

/** GM: Zombie Horde's burst (placed by Spell Automation) becomes difficult terrain and is tracked */
export async function onRegionCreated(region) {
    if (!on() || !isActiveGM()) return;
    const messageId = region.flags?.pf2e?.messageId;
    const message = messageId ? game.messages.get(messageId) : null;
    if (!message || region.flags?.[MOD]?.necro) return;
    const spell = spellOf(message);
    if (slugOf(spell) !== "zombie-horde") return;
    const caster = message.actor;
    const stats = casterSpellStats(caster, spell);
    const rank = Number(spell.rank ?? message.flags?.pf2e?.origin?.castRank ?? 3);
    const shape = region.shapes?.[0]?.toObject?.() ?? region.shapes?.[0];
    await region.update({
        [`flags.${MOD}.necro`]: { kind: "zombie-horde", caster: caster.uuid, shape, dc: stats.dc, dice: 3 + Math.max(0, rank - 3) },
    }).catch(() => {});
    await region.createEmbeddedDocuments?.("RegionBehavior", [difficultBehavior(spell.name, 2)]).catch((err) => log("Zombie Horde terrain:", err?.message));
}

onGM("necSaves", async ({ caster, tokens, statistic, dc, kind, options }) => {
    const casterActor = await fromUuid(caster);
    const results = [];
    for (const uuid of tokens) {
        const tok = await fromUuid(uuid);
        if (!tok?.actor) continue;
        const degree = await rollSave(tok, statistic, dc, options);
        if (kind === "tsunami" && degree !== null && degree <= 1) {
            const duration = { value: 1, unit: "rounds", expiry: "turn-start", sustained: false, casterTurn: true };
            await addCondition({ actor: tok.actor, token: tok, sourceName: t("GraveMore.TsunamiName"), origin: casterActor, slug: "immobilized", uuid: conditionUuid("immobilized"), name: game.pf2e?.ConditionManager?.getCondition?.("immobilized")?.name ?? "Immobilized", img: "icons/svg/net.svg", value: null, duration });
        }
        results.push(`${esc(tok.name)}: ${degreeName(degree)}`);
    }
    if (results.length) await postNote(t("GraveMore.SaveResults", { what: t(`GraveMore.Kind.${kind}`), results: results.join(", ") }), { actor: casterActor });
    return true;
});

/** Start of a creature's turn: Zombie Horde and Blossoming Gore; the caster's own turn grows the horde */
export async function onStartTurn(combatant) {
    if (!on() || !isActiveGM()) return;
    const token = combatant?.token ?? null;
    const actor = combatant?.actor ?? token?.actor;
    if (!token || !actor) return;
    const scene = token.parent;
    await ectoplasmRefresh(scene).catch(() => {});
    for (const region of necroRegions(scene)) {
        const n = region.flags[MOD].necro;
        const caster = fromUuidSync(n.caster);
        if (!caster) continue;
        // Zombie Horde: at the start of the caster's turn, its thralls in the horde are destroyed and it grows
        if (n.kind === "zombie-horde" && caster === actor) await feedTheHorde(region, caster);
        if (thrallInfoOf(token) || !regionHasToken(region, token)) continue;
        if (n.kind === "zombie-horde") {
            const degree = await rollSave(token, "fortitude", Number(n.dc), ["damaging-effect"]);
            const mult = [2, 1, 0.5, 0][degree ?? 1];
            if (mult > 0) await rollAndApply(`${n.dice ?? 3}d4[bludgeoning]`, token, { origin: caster, flavor: t("GraveMore.HordeFlavor", { result: degreeName(degree) }), mult });
        } else if (n.kind === "blossoming-gore") {
            await rollAndApply(`${n.bleed ?? 10}[persistent,bleed]`, token, { origin: caster, flavor: t("GraveMore.ThornsFlavor") });
        }
    }
}

export async function feedTheHorde(region, caster) {
    const n = region.flags[MOD].necro;
    const inside = thrallsOf(caster, region.parent).filter((tok) => regionHasToken(region, tok));
    if (!inside.length) return;
    for (const tok of inside) await destroyThrall(tok, "caster");
    const shape = { ...(n.shape ?? region.shapes?.[0]) };
    const max = feetToPx(30, region.parent);
    shape.radius = Math.min(max, (shape.radius ?? feetToPx(10, region.parent)) + inside.length * feetToPx(5, region.parent));
    await region.update({ shapes: [shape], [`flags.${MOD}.necro.shape`]: shape }).catch((err) => log("Zombie Horde:", err?.message));
    await postNote(t("GraveMore.HordeGrows", { count: inside.length }), { actor: caster });
}

/* -------------------------------------------- */
/*  Moving: Blossoming Gore, Blood Pool,         */
/*  Recurring Nightmare, Bone Burst, Ectoplasm  */
/* -------------------------------------------- */

/** GM: a token moved */
export async function onTokenMoved(doc, changes, options) {
    if (!on() || !isActiveGM()) return;
    if (changes?.x === undefined && changes?.y === undefined) return;
    if (options?.[MOD]?.push || options?.[MOD]?.forced) return;
    const scene = doc.parent;
    const movement = doc.movement ?? null;
    const size = gridSizeOf(scene);
    const fromPos = movement?.origin ?? null;
    const fromCenter = fromPos ? { x: fromPos.x + ((doc.width ?? 1) * size) / 2, y: fromPos.y + ((doc.height ?? 1) * size) / 2 } : null;
    const toCenter = centerOf(doc);
    const info = thrallInfoOf(doc);
    // Recurring Nightmare ends its move in a creature's space
    if (info?.variant === "recurring-nightmare") await nightmareFear(doc, info);
    // Living Graveyard Strides: 5 thralls along its path
    if (info?.variant === "living-graveyard" && fromPos) await graveyardStride(doc, info, fromPos);
    if (info || !doc.actor) {
        await ectoplasmRefresh(scene);
        return;
    }
    for (const region of necroRegions(scene)) {
        const n = region.flags[MOD].necro;
        const shape = n.shape ?? region.shapes?.[0];
        const entered = shapeHas(shape, toCenter) && !(fromCenter && shapeHas(shape, fromCenter));
        if (!entered) continue;
        const caster = fromUuidSync(n.caster);
        if (n.kind === "blossoming-gore") {
            await rollAndApply(`${n.bleed ?? 10}[persistent,bleed]`, doc, { origin: caster, flavor: t("GraveMore.ThornsFlavor") });
        } else if (n.kind === "blood-pool" && caster && !isEnemyOf(caster, doc.actor) && doc.actor !== caster) {
            const yes = await askOwner(doc.actor, { kind: "confirm", title: t("GraveMore.PoolTitle"), content: t("GraveMore.PoolAsk", { amount: n.amount }) }, 60_000);
            if (yes) {
                const healed = await healActor(doc.actor, Number(n.amount) || 0);
                await region.delete().catch(() => {});
                await postNote(t("GraveMore.PoolAbsorbed", { name: esc(doc.name), healed }), { actor: doc.actor });
            }
        }
    }
    if (fromPos) await boneBurstOnMove(doc, fromPos);
    await ectoplasmRefresh(scene);
}

async function nightmareFear(doc, info) {
    const caster = fromUuidSync(info.caster);
    if (!caster) return;
    const size = gridSizeOf(doc.parent);
    const rect = { x: doc.x, y: doc.y, w: (doc.width ?? 1) * size, h: (doc.height ?? 1) * size };
    const shared = [...(doc.parent?.tokens ?? [])].filter((tok) => tok.id !== doc.id && tok.actor && !thrallInfoOf(tok) && rectsOverlap(rect, { x: tok.x, y: tok.y, w: (tok.width ?? 1) * size, h: (tok.height ?? 1) * size }));
    for (const tok of shared) {
        const degree = await rollSave(tok, "will", Number(info.dc) || casterSpellStats(caster).dc, ["emotion", "fear", "mental", "inflicts:frightened"]);
        if (degree !== null && degree <= 1) {
            const value = degree === 0 ? 2 : 1;
            const current = (tok.actor.itemTypes?.condition ?? []).find((c) => c.slug === "frightened")?.value ?? 0;
            if (current < value) await tok.actor.increaseCondition?.("frightened", { value });
        }
        await postNote(t("GraveMore.NightmareFear", { target: esc(tok.name), result: degreeName(degree) }), { actor: caster });
    }
}

/** Living Graveyard: when it Strides, 5 thralls appear in empty spaces along its path */
async function graveyardStride(doc, info, fromPos) {
    const caster = fromUuidSync(info.caster);
    if (!caster) return;
    const size = gridSizeOf(doc.parent);
    const squares = doc.width ?? 4;
    const points = [];
    const steps = 12;
    for (let i = 0; i <= steps && points.length < 5; i++) {
        const x = fromPos.x + ((doc.x - fromPos.x) * i) / steps;
        const y = fromPos.y + ((doc.y - fromPos.y) * i) / steps;
        // squares along the edge of its space at this point of the path
        for (const [dx, dy] of [[-1, 0], [squares, 0], [0, -1], [0, squares], [-1, -1], [squares, squares]]) {
            const p = { x: Math.round(x / size + dx) * size, y: Math.round(y / size + dy) * size };
            if (points.length >= 5) break;
            if (points.some((q) => q.x === p.x && q.y === p.y)) continue;
            if (squareTaken(doc.parent, p, size)) continue;
            points.push(p);
        }
    }
    if (points.length) await createThrallsAt(caster, points.slice(0, 5), { sourceName: t("GraveMore.GraveyardName") });
}

function squareTaken(scene, p, size) {
    const rect = { x: p.x, y: p.y, w: size, h: size };
    return [...(scene?.tokens ?? [])].some((tok) => rectsOverlap(rect, { x: tok.x, y: tok.y, w: (tok.width ?? 1) * size, h: (tok.height ?? 1) * size }));
}

/** Free squares around a token or an area, closest first */
function freeSquaresAround(scene, center, radiusPx, count) {
    const size = gridSizeOf(scene);
    const out = [];
    for (let ring = 0; ring < 6 && out.length < count; ring++) {
        const r = radiusPx + ring * size;
        for (let a = 0; a < 360 && out.length < count; a += 15) {
            const x = Math.floor((center.x + Math.cos((a * Math.PI) / 180) * (r + size / 2)) / size) * size;
            const y = Math.floor((center.y + Math.sin((a * Math.PI) / 180) * (r + size / 2)) / size) * size;
            const p = { x, y };
            if (out.some((q) => q.x === x && q.y === y) || squareTaken(scene, p, size)) continue;
            out.push(p);
        }
    }
    return out;
}

/* -------------------------------------------- */
/*  End of turn: Blossoming Gore, auras          */
/* -------------------------------------------- */

export async function onEndTurn(combatant) {
    if (!on() || !isActiveGM()) return;
    const token = combatant?.token ?? null;
    const actor = combatant?.actor ?? token?.actor;
    if (!token || !actor || thrallInfoOf(token)) return;
    const scene = token.parent;
    // Blossoming Gore: a bleeding creature ending its turn in the field
    for (const region of necroRegions(scene, "blossoming-gore")) {
        if (!regionHasToken(region, token)) continue;
        const bleeding = (actor.itemTypes?.condition ?? []).some((c) => c.slug === "persistent-damage" && c.system?.persistent?.damageType === "bleed");
        if (!bleeding) continue;
        const n = region.flags[MOD].necro;
        const caster = fromUuidSync(n.caster);
        if (!caster) continue;
        const degree = await rollSave(token, "fortitude", Number(n.dc), []);
        if (degree === null || degree === 3) continue;
        const drained = degree === 0 ? 2 : 1;
        const current = (actor.itemTypes?.condition ?? []).find((c) => c.slug === "drained")?.value ?? 0;
        if (current < drained) await actor.increaseCondition?.("drained", { value: drained });
        const thralls = degree === 0 ? 2 : degree === 1 ? 1 : 0;
        if (thralls) {
            const shape = n.shape ?? region.shapes?.[0];
            const points = freeSquaresAround(scene, { x: shape.x, y: shape.y }, shape.radius ?? feetToPx(20, scene), thralls);
            if (points.length) await createThrallsAt(caster, points, { sourceName: t("GraveMore.GoreName") });
        }
        await postNote(t("GraveMore.GoreSave", { target: esc(token.name), result: degreeName(degree), thralls }), { actor: caster });
    }
    // Corrupted Ground, Hallowed Earth, Ectoplasmic Aura around each necromancer
    for (const caster of auraCasters(scene)) {
        if (caster.actor === actor) continue;
        const casterToken = caster.token;
        const level = Number(caster.actor.level ?? 1);
        const amount = Math.max(1, Math.floor((level - 2) / 4) * 2);
        const traits = actor.system?.traits?.value ?? actor.traits ?? [];
        const has = (t) => (Array.isArray(traits) ? traits.includes(t) : traits.has?.(t));
        const living = !has("undead") && !has("construct");
        if (caster.corrupted && feetApart(casterToken, token) <= 10 && (has("holy") || has("psychopomp"))) {
            const formula = has("holy") && living ? `${amount}[spirit],${amount}[void]` : `${amount}[spirit]`;
            await rollAndApply(formula.includes(",") ? `{${formula}}` : formula, token, { origin: caster.actor, flavor: t("GraveMore.CorruptedFlavor") });
        }
        if (caster.hallowed && feetApart(casterToken, token) <= 10 && has("unholy")) {
            const formula = has("undead") ? `{${amount}[spirit],${amount}[vitality]}` : `${amount}[spirit]`;
            await rollAndApply(formula, token, { origin: caster.actor, flavor: t("GraveMore.HallowedFlavor") });
        }
        if (caster.ectoplasm && feetApart(casterToken, token) <= 30 && isEnemyOf(caster.actor, actor)) {
            const degree = await rollSave(token, "fortitude", casterSpellStats(caster.actor).dc, ["area-effect"]);
            if (degree !== null && degree <= 1) {
                await actor.createEmbeddedDocuments("Item", [
                    {
                        type: "effect",
                        name: t("GraveMore.NoReactions"),
                        img: "icons/svg/cancel.svg",
                        system: {
                            slug: `${MOD}-no-reactions`,
                            description: { value: `<p>${t("GraveMore.NoReactionsText")}</p>` },
                            duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
                            tokenIcon: { show: true },
                            rules: [],
                        },
                    },
                ]);
            }
            await postNote(t("GraveMore.EctoSave", { target: esc(token.name), result: degreeName(degree) }), { actor: caster.actor });
        }
    }
}

function effectSlugOn(actor, slug) {
    return (actor?.itemTypes?.effect ?? []).some((e) => e.system?.slug === slug || slugOf(e) === slug);
}

/** Necromancers with an aura feat running */
function auraCasters(scene) {
    const out = [];
    const seen = new Set();
    for (const tok of scene?.tokens ?? []) {
        const actor = tok.actor;
        if (!actor || seen.has(actor.id) || actor.type !== "character") continue;
        seen.add(actor.id);
        const corrupted = effectSlugOn(actor, `${MOD}-corrupted-ground`);
        const hallowed = effectSlugOn(actor, `${MOD}-hallowed-earth`);
        const ectoplasm = effectSlugOn(actor, `${MOD}-ectoplasmic-aura`);
        if (corrupted || hallowed || ectoplasm) out.push({ actor, token: tok, corrupted, hallowed, ectoplasm });
    }
    return out;
}

/** Ectoplasmic Aura: you and allies within 30 feet have +1 AC (refreshed as tokens move and turns change) */
async function ectoplasmRefresh(scene) {
    const casters = auraCasters(scene).filter((c) => c.ectoplasm);
    for (const tok of scene?.tokens ?? []) {
        const actor = tok.actor;
        if (!actor || thrallInfoOf(tok)) continue;
        const inAura = casters.some((c) => (c.actor === actor || !isEnemyOf(c.actor, actor)) && feetApart(c.token, tok) <= 30);
        const existing = (actor.itemTypes?.effect ?? []).filter((e) => e.system?.slug === `${MOD}-ectoplasm-ac`);
        if (inAura && !existing.length) {
            await actor.createEmbeddedDocuments("Item", [
                {
                    type: "effect",
                    name: t("GraveMore.EctoAC"),
                    img: "icons/magic/defensive/shield-barrier-blue.webp",
                    system: {
                        slug: `${MOD}-ectoplasm-ac`,
                        description: { value: `<p>${t("GraveMore.EctoACText")}</p>` },
                        duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                        tokenIcon: { show: true },
                        rules: [{ key: "FlatModifier", selector: "ac", type: "circumstance", value: 1 }],
                    },
                    flags: { [MOD]: { ectoplasm: true } },
                },
            ]).catch(() => {});
        } else if (!inAura && existing.length) {
            await actor.deleteEmbeddedDocuments("Item", existing.map((e) => e.id)).catch(() => {});
        }
    }
}

/* -------------------------------------------- */
/*  Bone Burst                                  */
/* -------------------------------------------- */

const boneBurstAsked = new Map();

/** Thralls of a necromancer with Bone Burst adjacent to this creature, with the caster within 30 feet */
function boneBurstChances(creatureDoc, at = null) {
    const scene = creatureDoc.parent;
    const where = at ? { ...creatureDoc, x: at.x, y: at.y, parent: scene } : creatureDoc;
    const out = [];
    for (const tok of scene?.tokens ?? []) {
        const info = thrallInfoOf(tok);
        if (!info) continue;
        const caster = fromUuidSync(info.caster);
        if (!caster || !hasFeat(caster, "bone-burst") || !isEnemyOf(caster, creatureDoc.actor)) continue;
        const casterToken = tokenOfActor(caster);
        if (!casterToken || feetApart(casterToken, tok) > 30) continue;
        if (feetApart(tok, where) > 5) continue;
        out.push({ caster, thrall: tok });
    }
    return out;
}

async function offerBoneBurst(creatureDoc, at = null) {
    const chances = boneBurstChances(creatureDoc, at);
    const done = new Set();
    for (const { caster, thrall } of chances) {
        if (done.has(caster.id)) continue;
        const key = `${caster.id}:${roundKey() ?? Math.floor(Date.now() / 6000)}`;
        if (boneBurstAsked.get(caster.id) === key) continue;
        const prompter = game.modules.get("pf2e-shield-block-prompt");
        if (prompter?.active && prompter.api?.isReactionAvailable && !prompter.api.isReactionAvailable(caster, "general")) continue;
        done.add(caster.id);
        const yes = await askOwner(caster, { kind: "confirm", title: t("GraveMore.BoneBurst"), content: t("GraveMore.BoneBurstAsk", { target: esc(creatureDoc.name) }) }, 30_000);
        if (!yes) continue;
        boneBurstAsked.set(caster.id, key);
        if (prompter?.active) await prompter.api?.markReactionUsed?.(caster, "general", t("GraveMore.BoneBurst"))?.catch?.(() => {});
        await destroyThrall(thrall, "caster");
        const level = Number(caster.level ?? 1);
        const dice = level >= 18 ? 4 : level >= 12 ? 3 : 2;
        const degree = await rollSave(creatureDoc, "reflex", casterSpellStats(caster).dc, ["area-effect", "damaging-effect"]);
        const mult = [2, 1, 0.5, 0][degree ?? 1];
        if (mult > 0) await rollAndApply(`${dice}d10[piercing]`, creatureDoc, { origin: caster, flavor: t("GraveMore.BoneBurstFlavor", { result: degreeName(degree) }), mult });
    }
}

/** A creature leaves a square during a move: Bone Burst if it started adjacent to a thrall */
async function boneBurstOnMove(doc, fromPos) {
    await offerBoneBurst(doc, fromPos);
}

/* -------------------------------------------- */
/*  Spellshapes and next-spell feats            */
/* -------------------------------------------- */

const NEXT_SPELL_FEATS = ["vampiric-spell", "infuse-void", "overburdening-spell"];

function nextSpellFlag(actor) {
    return actor?.getFlag?.(MOD, "nextSpell") ?? null;
}

/** Feats used from the sheet that change the next spell */
async function onNextSpellFeat(caster, slug) {
    const current = nextSpellFlag(caster) ?? {};
    await caster.setFlag(MOD, "nextSpell", { ...current, [slug]: Date.now() });
    ui.notifications.info(t(`GraveMore.Ready.${slug}`));
}

/** A spell was cast: which next-spell feats apply to it (and use them up) */
async function claimNextSpell(message) {
    const caster = message.actor;
    const flag = nextSpellFlag(caster);
    const spell = spellOf(message);
    if (!spell) return [];
    const options = message.flags?.pf2e?.origin?.rollOptions ?? [];
    const out = [];
    for (const slug of NEXT_SPELL_FEATS) {
        const fresh = flag?.[slug] && Date.now() - flag[slug] < 10 * 60_000;
        const toggled = options.includes(`spellshape:${slug}`) || (slug === "vampiric-spell" && options.includes("spellshape:reach-spell") && hasFeat(caster, "vampiric-spell"));
        if (fresh || toggled) out.push(slug);
    }
    if (flag) await caster.unsetFlag(MOD, "nextSpell").catch(() => {});
    return out;
}

const trackedSpells = new Map();

/** Remember a spell under Vampiric Spell / Infuse Void so the damage it does can be measured */
async function trackSpell(message, feats) {
    const spell = spellOf(message);
    const caster = message.actor;
    if (!spell || !caster) return;
    if (feats.includes("infuse-void") && !(spell.system?.traits?.value ?? []).includes("necromancer")) return;
    const entry = { caster: caster.uuid, spellUuid: spell.uuid, feats, best: 0, killed: false, until: Date.now() + 120_000 };
    trackedSpells.set(spell.uuid, entry);
    await asGM({ action: "necTrack", entry });
    setTimeout(() => finishTracking(spell.uuid).catch((err) => warn("Vampiric Spell", err)), 20_000);
}
onGM("necTrack", async ({ entry }) => {
    trackedSpells.set(entry.spellUuid, entry);
    setTimeout(() => finishTracking(entry.spellUuid).catch((err) => warn("Vampiric Spell", err)), 20_000);
    return true;
});

afterDamageHandlers.push(async ({ actor, params, lost, hpAfter }) => {
    if (!isActiveGM()) return;
    const uuid = params?.item?.uuid;
    const entry = uuid ? trackedSpells.get(uuid) : null;
    if (!entry || Date.now() > entry.until) return;
    // "initial damage": the hit itself, not persistent damage rolled later
    entry.best = Math.max(entry.best, lost);
    if (hpAfter <= 0) entry.killed = true;
});

export async function finishTracking(spellUuid) {
    if (!isActiveGM()) return;
    const entry = trackedSpells.get(spellUuid);
    if (!entry || entry.done) return;
    entry.done = true;
    trackedSpells.delete(spellUuid);
    const caster = await fromUuid(entry.caster);
    if (!caster) return;
    if (entry.feats.includes("vampiric-spell") && entry.best > 0) {
        const value = Math.floor(entry.best / 2);
        const gained = await gainTempHP(caster, value);
        if (gained) {
            await caster.createEmbeddedDocuments("Item", [
                {
                    type: "effect",
                    name: t("GraveMore.VampiricName"),
                    img: "icons/magic/unholy/hand-claw-glow-orange.webp",
                    system: {
                        slug: `${MOD}-vampiric-spell`,
                        description: { value: `<p>${t("GraveMore.VampiricText", { value })}</p>` },
                        duration: { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
                        tokenIcon: { show: true },
                        rules: [],
                    },
                    flags: { [MOD]: { tempHP: value } },
                },
            ]);
        }
        await postNote(t("GraveMore.Vampiric", { caster: esc(caster.name), value }), { actor: caster });
    }
    if (entry.feats.includes("infuse-void") && entry.killed) {
        const last = caster.getFlag?.(MOD, "infuseVoidAt") ?? -Infinity;
        const now = game.time?.worldTime ?? 0;
        if (now - last >= 600) {
            const gained = await changeFocus(caster, 1);
            await caster.setFlag(MOD, "infuseVoidAt", now);
            await postNote(t("GraveMore.InfuseVoid", { caster: esc(caster.name), gained }), { actor: caster });
        }
    }
}

/** Vampiric Spell's temporary HP end with the effect */
export async function onEffectDeleted(item) {
    if (!isActiveGM()) return;
    if (item?.system?.slug === `${MOD}-ectoplasmic-aura`) {
        const tok = tokenOfActor(item.actor);
        await ectoplasmRefresh(tok?.parent ?? canvas?.scene);
        return;
    }
    const value = item?.flags?.[MOD]?.tempHP;
    const actor = item?.actor;
    if (!value || !actor) return;
    const temp = actor.system?.attributes?.hp?.temp ?? 0;
    if (temp > 0 && temp <= value) await actor.update({ "system.attributes.hp.temp": 0 }).catch(() => {});
}

/** Overburdening Spell: the single target gets the effect */
async function overburden(message) {
    const targets = message.flags?.[SPELL_MOD]?.targets ?? [...(game.user.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean);
    if (targets.length !== 1) {
        ui.notifications.warn(t("GraveMore.OverburdenOne"));
        return;
    }
    const tok = await fromUuid(targets[0]);
    if (!tok?.actor) return;
    await asGM({ action: "necEffect", actor: tok.actor.uuid, uuid: EFFECTS.overburdening, origin: message.actor?.uuid, token: tok.uuid });
}
onGM("necEffect", async ({ actor, uuid, origin, token }) => {
    const target = await fromUuid(actor);
    const originActor = origin ? await fromUuid(origin) : null;
    const tok = token ? await fromUuid(token) : null;
    if (target) await addEffectFromUuid(target, uuid, { origin: originActor, token: tok });
    return true;
});

/* -------------------------------------------- */
/*  Consume Thrall: a Focus Point for grave spells */
/* -------------------------------------------- */

/** After a focus spell: spend the grave-only point first if it was a grave spell */
async function spendGraveFocus(message) {
    const actor = message.actor;
    const spell = spellOf(message);
    const owed = Number(actor?.getFlag?.(MOD, "graveFocus") ?? 0);
    if (!owed || !spell) return;
    const value = actor.system?.resources?.focus?.value ?? 0;
    const grave = (spell.system?.traits?.value ?? []).includes("necromancer") && Number(spell.system?.cast?.focusPoints ?? 0) > 0;
    const left = grave ? owed - 1 : Math.min(owed, value);
    if (left <= 0) await actor.unsetFlag(MOD, "graveFocus");
    else await actor.setFlag(MOD, "graveFocus", left);
}

/* -------------------------------------------- */
/*  Life Tap                                    */
/* -------------------------------------------- */

const lifeTapDone = new Set();

/** GM: Life Tap's save is in: you or an ally within 30 feet of the thrall regains double the HP lost */
export async function onUpdateGM(message) {
    if (!on() || !isActiveGM()) return;
    const plan = message.flags?.[MOD]?.thrallUse;
    if (plan?.slug !== "life-tap" || lifeTapDone.has(message.id)) return;
    const saves = storedSaves(message);
    const entries = Object.entries(saves ?? {});
    if (!entries.length) return;
    lifeTapDone.add(message.id);
    const [tokenId, save] = entries[0];
    const degree = DEGREES.indexOf(save?.success ?? "");
    if (degree < 0 || degree === 3) return;
    const drained = [3, 2, 1][degree];
    const tok = canvas.scene?.tokens?.get?.(tokenId) ?? [...(canvas.scene?.tokens ?? [])].find((x) => x.id === tokenId);
    const level = Math.max(1, Number(tok?.actor?.level ?? tok?.actor?.system?.details?.level?.value ?? 1));
    const amount = 2 * level * drained;
    const caster = message.actor;
    const origin = { ...plan.origin, parent: canvas.scene };
    const candidates = [...(canvas.scene?.tokens ?? [])].filter((x) => x.actor && !thrallInfoOf(x) && (x.actor === caster || (!isEnemyOf(caster, x.actor) && feetApart(origin, x) <= 30)));
    const now = game.time?.worldTime ?? 0;
    const allowed = candidates.filter((x) => now - Number(x.actor.getFlag?.(MOD, "lifeTapAt") ?? -Infinity) >= 600);
    if (!allowed.length) return;
    const pick = allowed.length === 1 ? allowed[0].uuid : await askOwner(caster, { kind: "necPickCreature", title: t("GraveMore.LifeTapTitle", { amount }), options: allowed.map((x) => ({ value: x.uuid, label: x.name })) });
    const target = allowed.find((x) => x.uuid === pick);
    if (!target) return;
    const healed = await healActor(target.actor, amount);
    await target.actor.setFlag?.(MOD, "lifeTapAt", now).catch?.(() => {});
    await postNote(t("GraveMore.LifeTap", { name: esc(target.name), healed }), { actor: caster });
}

/* -------------------------------------------- */
/*  Deaths: Blood Pool, Final Spite             */
/* -------------------------------------------- */

deathHandlers.push(async ({ actor, token }) => {
    if (!on() || !isActiveGM()) return;
    const scene = token.parent;
    // Blood Pool: a creature with blood dies within 30 feet
    const traits = actor.system?.traits?.value ?? [];
    const bloodless = ["construct", "undead", "elemental", "ooze", "plant"].some((tr) => (Array.isArray(traits) ? traits.includes(tr) : false));
    if (actor.type === "npc" && !bloodless) {
        for (const tok of scene?.tokens ?? []) {
            const caster = tok.actor;
            if (!caster || caster.type !== "character" || !hasFeat(caster, "blood-pool") || feetApart(tok, token) > 30) continue;
            const prompter = game.modules.get("pf2e-shield-block-prompt");
            if (prompter?.active && prompter.api?.isReactionAvailable && !prompter.api.isReactionAvailable(caster, "general")) continue;
            const yes = await askOwner(caster, { kind: "confirm", title: t("GraveMore.PoolTitle"), content: t("GraveMore.PoolCreate", { target: esc(token.name) }) }, 30_000);
            if (!yes) continue;
            if (prompter?.active) await prompter.api?.markReactionUsed?.(caster, "general", t("GraveMore.PoolTitle"))?.catch?.(() => {});
            const [spot] = freeSquaresAround(scene, centerOf(token), (gridSizeOf(scene) * (token.width ?? 1)) / 2, 1);
            if (!spot) continue;
            const size = gridSizeOf(scene);
            await createNecroRegion(scene, { name: t("GraveMore.PoolTitle"), shape: { type: "rectangle", x: spot.x, y: spot.y, width: size, height: size, rotation: 0 }, kind: "blood-pool", caster, seconds: 60, color: "#b0001a", extra: { amount: Number(caster.level ?? 1) } });
            break;
        }
    }
    // Final Spite: you or a living ally within 30 feet is reduced to 0 HP
    const attacker = lastAttackerOf(actor);
    if (!attacker) return;
    for (const tok of scene?.tokens ?? []) {
        const caster = tok.actor;
        if (!caster || caster.type !== "character" || !hasFeat(caster, "final-spite")) continue;
        const ally = caster === actor || (!isEnemyOf(caster, actor) && feetApart(tok, token) <= 30 && !(traits.includes?.("undead")));
        if (!ally || !isEnemyOf(caster, attacker.actor)) continue;
        const last = caster.getFlag?.(MOD, "finalSpiteAt") ?? -Infinity;
        if ((game.time?.worldTime ?? 0) - last < 600) continue;
        const yes = await askOwner(caster, { kind: "confirm", title: t("GraveMore.FinalSpite"), content: t("GraveMore.FinalSpiteAsk", { target: esc(attacker.name), ally: esc(token.name) }) }, 30_000);
        if (!yes) continue;
        await caster.setFlag(MOD, "finalSpiteAt", game.time?.worldTime ?? 0);
        let degree = await rollSave(attacker, "fortitude", casterSpellStats(caster).dc, ["damaging-effect"]);
        // killed (an NPC at 0 HP dies): one degree worse
        if (degree !== null && actor.type === "npc") degree = Math.max(0, degree - 1);
        const dice = [8, 4, 2, 0][degree ?? 1];
        if (dice) await rollAndApply(`${dice}d4[persistent,poison]`, attacker, { origin: caster, flavor: t("GraveMore.FinalSpiteFlavor", { result: degreeName(degree) }) });
        break;
    }
});

/** The creature behind the most recent damage roll aimed at this actor */
function lastAttackerOf(actor) {
    const recent = [...(game.messages?.contents ?? [])].slice(-15).reverse();
    for (const m of recent) {
        const ctx = m.flags?.pf2e?.context;
        if (ctx?.type !== "damage-roll") continue;
        const target = ctx.target?.actor ?? null;
        const targets = m.flags?.[SPELL_MOD]?.targets ?? [];
        const hit = target === actor.uuid || targets.some((u) => fromUuidSync(u)?.actor === actor);
        if (!hit) continue;
        const tok = m.token ?? tokenOfActor(m.actor);
        if (tok?.actor && tok.actor !== actor) return tok;
    }
    return null;
}

/* -------------------------------------------- */
/*  Poison Drinker                              */
/* -------------------------------------------- */

async function poisonDrinker(message) {
    const ctx = message.flags?.pf2e?.context ?? {};
    const actor = message.actor;
    if (ctx.type !== "saving-throw" || ctx.outcome !== "criticalSuccess" || !hasFeat(actor, "poison-drinker")) return;
    if (!(ctx.domains ?? []).includes("fortitude") && message.flags?.pf2e?.modifierName !== "fortitude") return;
    const options = ctx.options ?? [];
    const origin = message.flags?.pf2e?.origin;
    const item = origin?.uuid ? fromUuidSync(origin.uuid) : null;
    const poison = options.includes("item:trait:poison") || options.includes("origin:item:trait:poison") || (item?.system?.traits?.value ?? []).includes("poison");
    if (!poison) return;
    const amount = item?.type === "spell" ? 2 * Number(origin.castRank ?? item.rank ?? 1) : Number(item?.level ?? item?.system?.level?.value ?? 1);
    if (!(await confirmDialog({ title: t("GraveMore.PoisonDrinker"), content: t("GraveMore.PoisonAsk", { amount }) }))) return;
    const prompter = game.modules.get("pf2e-shield-block-prompt");
    if (prompter?.active) await prompter.api?.markReactionUsed?.(actor, "general", t("GraveMore.PoisonDrinker"))?.catch?.(() => {});
    const healed = await heal(actor, amount);
    await postNote(t("GraveMore.PoisonHealed", { caster: esc(actor.name), healed }), { actor });
}

/* -------------------------------------------- */
/*  Feats with a lasting effect on you          */
/* -------------------------------------------- */

async function auraEffect(caster, slug, name, minutes) {
    const existing = (caster.itemTypes?.effect ?? []).filter((e) => e.system?.slug === `${MOD}-${slug}`);
    if (existing.length) await caster.deleteEmbeddedDocuments("Item", existing.map((e) => e.id));
    await caster.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name,
            img: "icons/magic/unholy/barrier-shield-glowing-pink.webp",
            system: {
                slug: `${MOD}-${slug}`,
                description: { value: `<p>${t(`GraveMore.AuraText.${slug}`)}</p>` },
                duration: { value: minutes, unit: "minutes", expiry: "turn-start", sustained: false },
                tokenIcon: { show: true },
                rules: [],
            },
        },
    ]);
}

const FEAT_USES = {
    "vampiric-spell": (caster) => onNextSpellFeat(caster, "vampiric-spell"),
    "infuse-void": (caster) => onNextSpellFeat(caster, "infuse-void"),
    "overburdening-spell": (caster) => onNextSpellFeat(caster, "overburdening-spell"),
    "corrupted-ground": (caster) => auraEffect(caster, "corrupted-ground", t("GraveMore.CorruptedName"), 1),
    "hallowed-earth": (caster) => auraEffect(caster, "hallowed-earth", t("GraveMore.HallowedName"), 1),
    async "ectoplasmic-aura"(caster, token) {
        await auraEffect(caster, "ectoplasmic-aura", t("GraveMore.EctoName"), 10);
        await asGM({ action: "necEcto", scene: token?.parent?.id ?? canvas.scene?.id });
    },
};
onGM("necEcto", async ({ scene }) => {
    await ectoplasmRefresh(game.scenes.get(scene));
    return true;
});

/* -------------------------------------------- */
/*  Thrall spells with extras                    */
/* -------------------------------------------- */

createdHandlers.push(async ({ caster, spell, spec, points, size }) => {
    if (!on()) return;
    const slug = slugOf(spell);
    if (slug === "recurring-nightmare") {
        // summoned into a creature's space: Will save or frightened
        await new Promise((r) => setTimeout(r, 300));
        const tok = thrallsOf(caster).find((x) => thrallInfoOf(x)?.variant === "recurring-nightmare" && points.some((p) => p.x === x.x && p.y === x.y));
        if (tok) await asGM({ action: "necNightmare", token: tok.uuid });
    }
    if (slug === "living-graveyard") {
        await new Promise((r) => setTimeout(r, 300));
        const graveyard = thrallsOf(caster).find((x) => thrallInfoOf(x)?.variant === "living-graveyard");
        if (!graveyard) return;
        const sceneDoc = graveyard.parent;
        const sq = gridSizeOf(sceneDoc);
        const center = centerOf(graveyard);
        const spots = freeSquaresAround(sceneDoc, center, (sq * (graveyard.width ?? 4)) / 2, 5);
        if (spots.length) await createThrallsAt(caster, spots, { sourceName: spell.name });
        // the shaking: Fortitude or prone for creatures in a 10-foot emanation
        const dc = casterSpellStats(caster, spell).dc;
        const near = [...(sceneDoc.tokens ?? [])].filter((x) => x.actor && !thrallInfoOf(x) && x.actor !== caster && feetApart(graveyard, x) <= 10);
        await asGM({ action: "necProne", caster: caster.uuid, tokens: near.map((x) => x.uuid), dc });
    }
});
onGM("necNightmare", async ({ token }) => {
    const doc = await fromUuid(token);
    const info = doc ? thrallInfoOf(doc) : null;
    if (doc && info) await nightmareFear(doc, info);
    return true;
});
onGM("necProne", async ({ caster, tokens, dc }) => {
    const casterActor = await fromUuid(caster);
    const results = [];
    for (const uuid of tokens) {
        const tok = await fromUuid(uuid);
        if (!tok?.actor) continue;
        const degree = await rollSave(tok, "fortitude", dc, ["inflicts:prone"]);
        if (degree !== null && degree <= 1 && !tok.actor.hasCondition?.("prone")) await tok.actor.increaseCondition?.("prone");
        results.push(`${esc(tok.name)}: ${degreeName(degree)}`);
    }
    if (results.length) await postNote(t("GraveMore.SaveResults", { what: t("GraveMore.Kind.graveyard"), results: results.join(", ") }), { actor: casterActor });
    return true;
});

/** Perfected Thrall: a critical hit creates up to 4 thralls adjacent to it or the target */
async function perfectedCrit(message) {
    const token = message.token ?? tokenOfActor(message.actor);
    const info = token ? thrallInfoOf(token) : null;
    if (info?.variant !== "perfected-thrall") return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type !== "attack-roll" || ctx.outcome !== "criticalSuccess") return;
    const caster = fromUuidSync(info.caster);
    if (!caster) return;
    const target = ctx.target?.token ? await fromUuid(ctx.target.token) : null;
    const art = await thrallArt(grimFascinationOf(caster));
    const points = [];
    for (const anchor of [token, target].filter(Boolean)) {
        if (points.length >= 4) break;
        const more = await placeThralls({ count: 4 - points.length, img: art.token, casterToken: anchor, range: 5 });
        points.push(...more);
        if (!more.length) break;
    }
    if (points.length) await createThrallsAt(caster, points, { sourceName: t("GraveMore.PerfectedName"), art });
}

/* -------------------------------------------- */
/*  Hooks from main.js                          */
/* -------------------------------------------- */

function isUseCard(message) {
    const item = message?.item;
    if (!item || !["feat", "action"].includes(item.type)) return false;
    if ((message.rolls?.length ?? 0) > 0) return false;
    const ctx = message.flags?.pf2e?.context;
    return !ctx || ctx.type === "self-effect";
}

export async function onCreateMine(message) {
    if (!on()) return;
    const caster = message.actor;
    if (!caster) return;
    if (isUseCard(message)) {
        const fn = FEAT_USES[slugOf(message.item)];
        if (fn) await fn(caster, message.token ?? tokenOfActor(caster), message).catch((err) => warn(`Necromancer ${slugOf(message.item)}`, err));
    }
    if (isSpellCastMessage(message)) {
        const plan = message.flags?.[MOD]?.thrallUse;
        if (plan) await afterThrallSpellAreas(message, plan).catch((err) => warn("Grave spell area", err));
        await spendGraveFocus(message).catch(() => {});
        const feats = await claimNextSpell(message);
        if (feats.includes("vampiric-spell") || feats.includes("infuse-void")) await trackSpell(message, feats);
        if (feats.includes("overburdening-spell")) await overburden(message).catch((err) => warn("Overburdening Spell", err));
    }
    await poisonDrinker(message).catch((err) => warn("Poison Drinker", err));
}

export async function onCreateGM(message) {
    if (!on()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    const actor = message.actor;
    const token = message.token ?? tokenOfActor(actor);
    // Bone Burst: a ranged attack, or a manipulate action (a spell with the trait), next to a thrall
    if (token && actor && !thrallInfoOf(token)) {
        const ranged = ctx.type === "attack-roll" && (ctx.options ?? []).some((o) => o === "item:ranged" || o === "ranged" || o.startsWith("item:range-increment"));
        const manipulate = isSpellCastMessage(message) && (spellOf(message)?.system?.traits?.value ?? []).includes("manipulate");
        if (ranged || manipulate) await offerBoneBurst(token).catch((err) => warn("Bone Burst", err));
    }
    await perfectedCrit(message).catch((err) => warn("Perfected Thrall", err));
}

/** Hooked to deleteItem by main.js */
export async function onItemDeleted(item) {
    await onEffectDeleted(item).catch(() => {});
}

