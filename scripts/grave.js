/**
 * Necromancer: grave spells, feats and reactions that use thralls.
 *
 * - Spells that target "1 of your thralls": the caster picks the thrall before the spell is cast (no Focus Point is
 *   spent if they cancel), the spell's area comes from the thrall's space (Spell Automation reads it), then the thrall
 *   is destroyed. Reach of the Dead and Beckoning Dirge cast the next spell from a thrall the same way.
 * - "Whenever you destroy a thrall": Become as Spirit, Reinforced Skeleton, Sanguine Mastery, Thick Skin.
 * - Thralls from feats and reactions: Inevitable Return (Endless Return), Instinctual Creation, Instant Army,
 *   Bind Heroic Spirit, Amalgamate.
 * - Focus: Consume Thrall, Refocus (destroy a thrall for 2 Focus Points, Grave Focus), Reclaim Power (Power Hungry).
 * - Others: Sanguine Transference, Thrall Charge, Bony Barrage's bone armor, Body Shield, Wings of Bone and Sinew,
 *   Osteo Armaments, Collateral Reinforcement, Draining Strike, March of the Dead, Skeletal Lancers, Bloody Tendrils.
 */

import {
    MOD, setting, t, log, warn, isActiveGM, esc, onAsk, onGM, askOwner, asGM, postNote, roundKey, isEnemyOf,
    isPlayerCreature, promptSave, rollSaveQuietly, rollAndApply, addCondition, conditionUuid, addEffectFromUuid,
    confirmDialog, choose, setConditionAtLeast,
} from "./core.js";
import {
    slugOf, hasFeat, thrallsOf, thrallCandidates, thrallInfoOf, destroyThrall, destroyHandlers, deathHandlers, createThrallsAt,
    placeThralls, thrallArt, grimFascinationOf, casterSpellStats, spellOf, isSpellCastMessage,
} from "./necromancer.js";

const EFFECTS = {
    becomeAsSpirit: "Compendium.pf2e.feat-effects.Item.BCWpJb8yCCA8aGT8",
    reinforcedSkeleton: "Compendium.pf2e.feat-effects.Item.Tf9i4pIixA0RqLav",
    thrallCharge: "Compendium.pf2e.spell-effects.Item.Wd1fYphfUNpZlgcH",
    bonyBarrage: "Compendium.pf2e.spell-effects.Item.77AwscdL6dI0ZfnH",
    bindHeroicSpirit: "Compendium.pf2e.spell-effects.Item.z5eKhhGw4vIFg9a9",
};

const on = () => {
    try {
        return !!setting("enabled") && !!setting("necThralls");
    } catch {
        return false;
    }
};

/* -------------------------------------------- */
/*  Geometry                                    */
/* -------------------------------------------- */

function gridSizeOf(scene = canvas?.scene) {
    return canvas?.grid?.size ?? scene?.grid?.size ?? 100;
}

/** Feet between two token spaces, PF2e style (adjacent = 5 feet, 5-10-5 diagonals) */
export function feetApart(a, b) {
    if (!a || !b) return Infinity;
    const size = gridSizeOf(a.parent ?? canvas?.scene);
    const span = (pos, w) => [pos, pos + (w ?? 1) * size];
    const steps = (a0, a1, b0, b1) => {
        if (a1 <= b0) return Math.round((b0 - a1) / size) + 1;
        if (b1 <= a0) return Math.round((a0 - b1) / size) + 1;
        return 0;
    };
    const [ax0, ax1] = span(a.x, a.width);
    const [ay0, ay1] = span(a.y, a.height);
    const [bx0, bx1] = span(b.x, b.width);
    const [by0, by1] = span(b.y, b.height);
    const dx = steps(ax0, ax1, bx0, bx1);
    const dy = steps(ay0, ay1, by0, by1);
    const diag = Math.min(dx, dy);
    const straight = Math.max(dx, dy) - diag;
    return (straight + diag + Math.floor(diag / 2)) * (canvas?.scene?.grid?.distance ?? 5);
}

function centerOf(doc) {
    const size = gridSizeOf(doc?.parent);
    return { x: doc.x + ((doc.width ?? 1) * size) / 2, y: doc.y + ((doc.height ?? 1) * size) / 2 };
}

function tokenOfActor(actor) {
    return actor?.token ?? actor?.getActiveTokens?.(false, true)?.[0] ?? null;
}

function spellRangeFeet(spell) {
    return Number(String(spell?.system?.range?.value ?? "").match(/(\d+)\s*(?:feet|foot|ft)/i)?.[1]) || null;
}

/* -------------------------------------------- */
/*  Choosing thralls                            */
/* -------------------------------------------- */

/** Let the user click one of these tokens on the map; resolves to it or null (right-click or Escape) */
export function clickToken(candidates, hint) {
    if (!canvas?.ready || !candidates.length) return Promise.resolve(null);
    ui.notifications.info(hint);
    return new Promise((resolve) => {
        const finish = (value) => {
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", key, true);
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            const p = canvas.mousePosition ?? { x: 0, y: 0 };
            const size = gridSizeOf();
            const hit = candidates.find((c) => p.x >= c.x && p.x < c.x + (c.width ?? 1) * size && p.y >= c.y && p.y < c.y + (c.height ?? 1) * size);
            if (hit) finish(hit);
            else ui.notifications.warn(t("Grave.NotAThrall"));
        };
        const key = (event) => {
            if (event.key === "Escape") finish(null);
        };
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", key, true);
    });
}

/**
 * Pick one of the caster's thralls. `near` is a token (or a list of tokens) the thrall must be within `range` feet
 * of. With one candidate it's chosen straight away; with more, the user clicks one.
 */
export async function pickThrall(caster, { near = null, range = null, exclude = [], hint = null, quiet = false } = {}) {
    const anchors = (Array.isArray(near) ? near : [near]).filter(Boolean);
    const candidates = thrallCandidates(caster).filter((tok) => {
        if (exclude.includes(tok.id)) return false;
        if (!range || !anchors.length) return true;
        return anchors.some((a) => feetApart(a, tok) <= range);
    });
    if (!candidates.length) {
        if (!quiet) ui.notifications.warn(range ? t("Grave.NoThrallInRange", { range }) : t("Grave.NoThrall"));
        return null;
    }
    if (candidates.length === 1) return candidates[0];
    return clickToken(candidates, hint ?? t("Grave.ClickThrall"));
}

/** Pick up to `count` thralls one after another (Escape stops early) */
export async function pickThralls(caster, { count, ...options }) {
    const chosen = [];
    while (chosen.length < count) {
        const left = thrallCandidates(caster).filter((tok) => !chosen.includes(tok));
        if (!left.length) break;
        const hint = t("Grave.ClickThrallN", { n: chosen.length + 1, count });
        const tok = await pickThrall(caster, { ...options, exclude: chosen.map((c) => c.id), hint, quiet: chosen.length > 0 });
        if (!tok) break;
        chosen.push(tok);
        // With exactly one candidate pickThrall doesn't ask; don't loop forever on it
        if (left.length === 1) break;
    }
    return chosen;
}

/* -------------------------------------------- */
/*  Spells that use a thrall                    */
/* -------------------------------------------- */

const pendingCasts = new Map();

/** "1 of your thralls" */
export function targetsThrall(spell) {
    return /\b(?:1|one) of your thralls\b/i.test(String(spell?.system?.target?.value ?? ""));
}

function rollOptionOn(actor, option) {
    try {
        const all = actor?.rollOptions?.all ?? {};
        if (all[option]) return true;
        return (actor?.getRollOptions?.(["spellcasting", "all"]) ?? []).includes(option);
    } catch {
        return false;
    }
}

/** Reach of the Dead or Beckoning Dirge waiting for the next spell this turn */
function castFromThrallPending(actor) {
    const flag = actor?.getFlag?.(MOD, "castFromThrall");
    if (flag && (flag.round === null || flag.round === roundKey() || Date.now() - (flag.at ?? 0) < 60_000)) return flag;
    if (rollOptionOn(actor, "spellshape:reach-of-the-dead")) return { source: "reach-of-the-dead", range: 60 };
    return null;
}

/**
 * Before a spell is cast: does it use a thrall? Resolves to a plan, null (nothing to do), or false (cancel the cast).
 */
export async function planThrallUse(actor, spell) {
    if (!on() || !actor || !spell) return null;
    if (graveOnlyFocusBlocks(actor, spell)) {
        ui.notifications.warn(t("Grave.GraveOnlyFocus", { spell: spell.name }));
        return false;
    }
    const slug = slugOf(spell);
    const casterToken = tokenOfActor(actor);
    let mode = null, range = null;
    if (targetsThrall(spell)) {
        mode = "target";
        range = spellRangeFeet(spell) ?? 30;
    } else {
        const pending = castFromThrallPending(actor);
        if (pending && spellRangeFeet(spell)) {
            mode = pending.source ?? "reach-of-the-dead";
            range = pending.range ?? 60;
        }
    }
    if (!mode) return null;
    const focusCost = Number(spell.system?.cast?.focusPoints ?? 0);
    if (focusCost > 0 && (actor.system?.resources?.focus?.value ?? 0) < focusCost) return null; // the system says why
    const thrall = await pickThrall(actor, { near: casterToken, range, hint: t("Grave.ClickThrallFor", { spell: spell.name }) });
    if (!thrall) {
        if (mode === "target") {
            ui.notifications.warn(t("Grave.SpellNeedsThrall", { spell: spell.name }));
            return false;
        }
        return null;
    }
    if (mode !== "target") await actor.unsetFlag?.(MOD, "castFromThrall")?.catch?.(() => {});
    const area = spell.system?.area ?? null;
    let burstRange = null;
    if (area?.type === "burst") burstRange = mode === "target" ? Math.max(0, Number(area.value ?? 5) - 5) : spellRangeFeet(spell);
    let boneArmor = false;
    if (slug === "bony-barrage" && thrallsOf(actor).length > 1) {
        boneArmor = await confirmDialog({ title: spell.name, content: t("Grave.BoneArmorAsk") });
    }
    return {
        mode,
        slug,
        tokenUuid: thrall.uuid,
        tokenId: thrall.id,
        name: thrall.name,
        origin: { x: thrall.x, y: thrall.y, width: thrall.width ?? 1, height: thrall.height ?? 1, shape: 0 },
        destroy: mode !== "target" || !["thrall-charge", "sanguine-transference"].includes(slug),
        burstRange,
        boneArmor,
        rank: spell.rank ?? null,
    };
}

/** Consume Thrall's Focus Point can only be spent on a grave spell */
export function graveOnlyFocusBlocks(actor, spell) {
    const owed = Number(actor?.getFlag?.(MOD, "graveFocus") ?? 0);
    const cost = Number(spell?.system?.cast?.focusPoints ?? 0);
    if (!owed || !cost) return false;
    if ((spell.system?.traits?.value ?? []).includes("necromancer")) return false;
    const value = actor.system?.resources?.focus?.value ?? 0;
    return value - owed < cost;
}

/** Wrap casting so the thrall is chosen before any Focus Point or slot is spent */
export function registerCastWrapper() {
    const target = "CONFIG.PF2E.Item.documentClasses.spellcastingEntry.prototype.cast";
    const wrapper = async function (wrapped, spell, options = {}) {
        let plan = null;
        try {
            plan = await planThrallUse(this.actor ?? spell?.actor, spell);
        } catch (err) {
            warn("Choosing a thrall", err);
        }
        if (plan === false) return undefined;
        if (plan) pendingCasts.set(spell.actor?.id ?? this.actor?.id, { ...plan, spellId: spell.id, at: Date.now() });
        return wrapped(spell, options);
    };
    if (globalThis.libWrapper) libWrapper.register(MOD, target, wrapper, "MIXED");
    else {
        const proto = CONFIG.PF2E?.Item?.documentClasses?.spellcastingEntry?.prototype;
        if (!proto?.cast) return;
        const original = proto.cast;
        proto.cast = function (...args) {
            return wrapper.call(this, original.bind(this), ...args);
        };
    }
}

/** Put the chosen thrall on the spell's card before it's created (sync) */
export function onPreCreate(message, userId) {
    if (!on() || userId !== game.user.id) return;
    const actor = message.actor;
    const plan = actor ? pendingCasts.get(actor.id) : null;
    if (!plan) return;
    const spell = spellOf(message);
    if (!spell || (plan.spellId && spell.id !== plan.spellId) || Date.now() - plan.at > 120_000) return;
    pendingCasts.delete(actor.id);
    const { spellId: _s, at: _a, ...stored } = plan;
    const update = { [`flags.${MOD}.thrallUse`]: stored };
    if (plan.boneArmor) update[`flags.${MOD}.spareAllies`] = true;
    message.updateSource(update);
}

/** After the spell's card: destroy the thrall, or do what the spell does with it */
async function afterThrallSpell(message, plan) {
    const caster = message.actor;
    const thrall = await fromUuid(plan.tokenUuid);
    if (!caster) return;
    if (plan.slug === "sanguine-transference" && plan.mode === "target") {
        const casterToken = message.token ?? tokenOfActor(caster);
        if (thrall && casterToken) await asGM({ action: "necSwap", a: casterToken.uuid, b: thrall.uuid });
        return;
    }
    if (plan.slug === "thrall-charge" && plan.mode === "target") {
        if (thrall?.actor) await addEffectFromUuid(thrall.actor, EFFECTS.thrallCharge, { origin: caster, item: spellOf(message), token: thrall }).catch((err) => warn("Thrall Charge", err));
        return;
    }
    if (plan.destroy && thrall) await destroyThrall(thrall, "caster");
}

onGM("necSwap", async ({ a, b }) => {
    const docA = await fromUuid(a);
    const docB = await fromUuid(b);
    if (!docA || !docB) return false;
    const posA = { x: docA.x, y: docA.y };
    const posB = { x: docB.x, y: docB.y };
    // Teleport-like: no movement animation, no reactions
    await docB.update({ x: -10_000, y: -10_000 }, { animate: false, [MOD]: { forced: true } });
    await docA.update(posB, { animate: false, [MOD]: { forced: true } });
    await docB.update(posA, { animate: false, [MOD]: { forced: true } });
    return true;
});

/* -------------------------------------------- */
/*  "Whenever you destroy a thrall"             */
/* -------------------------------------------- */

const roundOnce = new Map();

function oncePerRound(key) {
    const round = roundKey() ?? `t${Math.floor(Date.now() / 6000)}`;
    if (roundOnce.get(key) === round) return false;
    roundOnce.set(key, round);
    return true;
}

destroyHandlers.push(async ({ caster, tokenDoc, byCaster }) => {
    if (!byCaster || !on()) return;
    const casterToken = tokenOfActor(caster);
    if (hasFeat(caster, "become-as-spirit")) await addEffectFromUuid(caster, EFFECTS.becomeAsSpirit, { origin: caster, token: casterToken });
    if (hasFeat(caster, "reinforced-skeleton")) await addEffectFromUuid(caster, EFFECTS.reinforcedSkeleton, { origin: caster, token: casterToken });
    if (hasFeat(caster, "sanguine-mastery")) await sanguineMastery(caster, tokenDoc);
    if (hasFeat(caster, "thick-skin") && oncePerRound(`thick-skin:${caster.id}`)) await thickSkin(caster, casterToken);
});

/** Sanguine Mastery: a creature adjacent to the thrall takes 1 bleed, or its bleed goes up by 1 (once per round) */
async function sanguineMastery(caster, thrallDoc) {
    const scene = thrallDoc.parent;
    const adjacent = [...(scene?.tokens ?? [])].filter((tok) => tok.id !== thrallDoc.id && tok.actor && !thrallInfoOf(tok) && feetApart(tok, thrallDoc) <= 5);
    const enemies = adjacent.filter((tok) => isEnemyOf(caster, tok.actor));
    const pool = enemies.length ? enemies : adjacent;
    if (!pool.length) return;
    let target = pool[0];
    if (pool.length > 1) {
        const id = await askOwner(caster, { kind: "necPickCreature", title: t("Grave.SanguineTitle"), options: pool.map((p) => ({ value: p.uuid, label: p.name })) });
        target = pool.find((p) => p.uuid === id) ?? pool[0];
    }
    const actor = target.actor;
    const bleeding = (actor.itemTypes?.condition ?? []).find((c) => c.slug === "persistent-damage" && c.system?.persistent?.damageType === "bleed");
    if (bleeding) {
        if (!oncePerRound(`sanguine:${target.uuid}`)) return;
        const formula = String(bleeding.system?.persistent?.formula ?? "1");
        await bleeding.update({ "system.persistent.formula": `(${formula})+1` }).catch((err) => warn("Sanguine Mastery", err));
        await postNote(t("Grave.SanguineMore", { target: esc(target.name) }), { actor: caster });
        return;
    }
    await rollAndApply("1[bleed]", target, { origin: caster, flavor: t("Grave.SanguineFlavor") });
}

/** Thick Skin: the first thrall each round makes adjacent enemies save or be sickened 1 */
async function thickSkin(caster, casterToken) {
    if (!casterToken) return;
    const dc = casterSpellStats(caster).dc;
    const enemies = [...(casterToken.parent?.tokens ?? [])].filter((tok) => tok.actor && isEnemyOf(caster, tok.actor) && feetApart(tok, casterToken) <= 5);
    for (const tok of enemies) {
        const degree = await rollFortitude(tok, dc, ["area-effect", "inflicts:sickened"]);
        if (degree !== null && degree <= 1) await setConditionAtLeast(tok.actor, "sickened", 1);
        await postNote(t("Grave.ThickSkin", { target: esc(tok.name), result: degreeName(degree) }), { actor: caster });
    }
}

function degreeName(degree) {
    const key = ["criticalFailure", "failure", "success", "criticalSuccess"][degree];
    return key ? t(`Grave.Degree.${key}`) : "—";
}

/** A Fortitude save for this token: players roll it, NPCs are rolled; resolves to 0-3 or null */
function rollFortitude(tok, dc, extraRollOptions = []) {
    return rollSave(tok, "fortitude", dc, extraRollOptions);
}

async function rollSave(tok, statistic, dc, extraRollOptions = []) {
    if (isPlayerCreature(tok.actor)) return promptSave(tok, { saveType: statistic, dc, extraRollOptions });
    const stored = await rollSaveQuietly({ token: tok, statistic, dc, secret: true, extraRollOptions });
    const deg = ["criticalFailure", "failure", "success", "criticalSuccess"].indexOf(stored?.outcome ?? stored?.success ?? "");
    return deg < 0 ? null : deg;
}

onAsk("necPickCreature", async (data) => choose({ title: data.title, options: data.options }));

/* -------------------------------------------- */
/*  Inevitable Return (and Endless Return)      */
/* -------------------------------------------- */

const SIZES_OK = ["sm", "med"];

deathHandlers.push(async ({ actor, token }) => {
    if (!on() || !isActiveGM() || actor?.type !== "npc") return;
    const size = actor.system?.traits?.size?.value ?? actor.size;
    if (!SIZES_OK.includes(size)) return;
    for (const caster of necromancersOn(token.parent)) {
        if (!(caster.itemTypes?.action ?? []).some((a) => slugOf(a) === "inevitable-return")) continue;
        if (!isEnemyOf(caster, actor)) continue;
        const casterToken = tokenOfActor(caster);
        if (!casterToken || feetApart(casterToken, token) > 30) continue;
        if (!inevitableReturnLeft(caster)) continue;
        const yes = await askOwner(caster, { kind: "inevitableReturn", caster: caster.uuid, target: token.name }, 30_000);
        if (!yes) continue;
        await useInevitableReturn(caster);
        await asCasterCreate(caster, [{ x: token.x, y: token.y }], { size, sourceName: t("Grave.InevitableReturn") });
        break;
    }
});

/** Characters on the scene whose players have thrall automation (anyone with Command a Thrall) */
function necromancersOn(scene) {
    const seen = new Set();
    const out = [];
    for (const tok of scene?.tokens ?? []) {
        const actor = tok.actor;
        if (!actor || seen.has(actor.id) || actor.type !== "character") continue;
        seen.add(actor.id);
        if ((actor.itemTypes?.action ?? []).some((a) => ["command-a-thrall", "inevitable-return"].includes(slugOf(a)))) out.push(actor);
    }
    return out;
}

function inevitableReturnLeft(caster) {
    const state = caster.getFlag?.(MOD, "inevitableReturn") ?? {};
    const round = roundKey();
    if (!round) return true;
    const used = state.round === round ? state.used ?? 0 : 0;
    const allowed = hasFeat(caster, "endless-return") ? 2 : 1;
    if (used >= allowed) return false;
    // Without Endless Return's extra reaction, it needs the general reaction
    const prompter = game.modules.get("pf2e-shield-block-prompt");
    const extraLeft = hasFeat(caster, "endless-return") && used === 0;
    if (!extraLeft && prompter?.active && prompter.api?.isReactionAvailable && !prompter.api.isReactionAvailable(caster, "general")) return false;
    return true;
}

async function useInevitableReturn(caster) {
    const round = roundKey();
    const state = caster.getFlag?.(MOD, "inevitableReturn") ?? {};
    const used = state.round === round ? state.used ?? 0 : 0;
    await caster.setFlag?.(MOD, "inevitableReturn", { round, used: used + 1 });
    const extra = hasFeat(caster, "endless-return") && used === 0;
    const prompter = game.modules.get("pf2e-shield-block-prompt");
    if (!extra && prompter?.active) await prompter.api?.markReactionUsed?.(caster, "general", t("Grave.InevitableReturn"))?.catch?.(() => {});
}

onAsk("inevitableReturn", async (data) => confirmDialog({ title: t("Grave.InevitableReturn"), content: t("Grave.InevitableAsk", { target: esc(data.target) }) }));

/** Create thralls for a caster from the GM's side (the data is built here; the GM creates them) */
async function asCasterCreate(caster, points, options) {
    return createThrallsAt(caster, points, options);
}

/* -------------------------------------------- */
/*  Using feats and actions                     */
/* -------------------------------------------- */

function isUseCard(message) {
    const item = message?.item;
    if (!item || !["feat", "action"].includes(item.type)) return false;
    if ((message.rolls?.length ?? 0) > 0) return false;
    const ctx = message.flags?.pf2e?.context;
    return !ctx || ctx.type === "self-effect";
}

async function changeFocus(actor, delta, { full = false } = {}) {
    const focus = actor.system?.resources?.focus;
    if (!focus) return 0;
    const max = focus.max ?? 0;
    const value = focus.value ?? 0;
    const next = full ? max : Math.min(max, value + delta);
    if (next !== value) await actor.update({ "system.resources.focus.value": next });
    return next - value;
}

async function healActor(actor, amount) {
    const hp = actor.system?.attributes?.hp;
    if (!hp || amount <= 0) return 0;
    const gained = Math.max(0, Math.min(amount, (hp.max ?? 0) - (hp.value ?? 0)));
    if (gained) await actor.update({ "system.attributes.hp.value": hp.value + gained });
    return gained;
}

const FEAT_USES = {
    async "reach-of-the-dead"(caster) {
        await caster.setFlag(MOD, "castFromThrall", { source: "reach-of-the-dead", range: 60, round: roundKey(), at: Date.now() });
        ui.notifications.info(t("Grave.ReachReady"));
    },
    async "beckoning-dirge"(caster) {
        await caster.setFlag(MOD, "castFromThrall", { source: "beckoning-dirge", range: 60, round: roundKey(), at: Date.now() });
        ui.notifications.info(t("Grave.DirgeReady"));
    },
    async "consume-thrall"(caster, token) {
        if ((caster.system?.resources?.focus?.value ?? 0) > 0) ui.notifications.warn(t("Grave.ConsumeNeedsZero"));
        const thrall = await pickThrall(caster, { near: token, range: 30 });
        if (!thrall) return;
        await destroyThrall(thrall, "caster");
        const gained = await changeFocus(caster, 1);
        if (gained > 0) await caster.setFlag(MOD, "graveFocus", Number(caster.getFlag?.(MOD, "graveFocus") ?? 0) + gained);
        await postNote(t("Grave.Consumed", { caster: esc(caster.name), gained }), { actor: caster });
    },
    async refocus(caster) {
        if (!(caster.itemTypes?.feat ?? []).some((i) => slugOf(i) === "grave-spells")) return;
        const full = hasFeat(caster, "grave-focus");
        let points = 1;
        const thralls = thrallsOf(caster);
        if (!full && thralls.length && (await confirmDialog({ title: t("Grave.RefocusTitle"), content: t("Grave.RefocusAsk") }))) {
            const thrall = await pickThrall(caster);
            if (thrall) {
                await destroyThrall(thrall, "caster");
                points = 2;
            }
        }
        const gained = await changeFocus(caster, points, { full });
        await postNote(t(full ? "Grave.RefocusFull" : "Grave.Refocused", { caster: esc(caster.name), gained }), { actor: caster });
    },
    async "reclaim-power"(caster, token) {
        const chosen = await pickThralls(caster, { count: 3, near: token, range: 60 });
        if (!chosen.length) return;
        const level = Number(caster.level ?? 1);
        for (const thrall of chosen) await destroyThrall(thrall, "caster");
        const healed = await asGM({ action: "necHeal", actor: caster.uuid, amount: level * chosen.length });
        const parts = [t("Grave.Reclaimed", { caster: esc(caster.name), count: chosen.length, healed: healed ?? 0 })];
        if (chosen.length >= 3) {
            const slugs = ["clumsy", "enfeebled", "frightened", "sickened", "stupefied"];
            const present = (caster.itemTypes?.condition ?? []).filter((c) => slugs.includes(c.slug) && (c.value ?? 0) > 0);
            const pick = present.length > 1 ? await choose({ title: t("Grave.ReclaimCondition"), options: present.map((c) => ({ value: c.id, label: `${c.name} ${c.value}` })) }) : present[0]?.id;
            const cond = present.find((c) => c.id === pick);
            if (cond) {
                await caster.decreaseCondition(cond.slug);
                parts.push(t("Grave.ReclaimLowered", { condition: esc(cond.name) }));
            }
            if (hasFeat(caster, "power-hungry")) {
                await changeFocus(caster, 0, { full: true });
                parts.push(t("Grave.PowerHungry"));
            }
        }
        await postNote(parts.join(" "), { actor: caster });
    },
    async "body-shield"(caster, token) {
        const thrall = await pickThrall(caster, { near: token, range: 5 });
        if (thrall) await destroyThrall(thrall, "caster");
    },
    async "wings-of-bone-and-sinew"(caster, token) {
        const thrall = await pickThrall(caster, { near: token, range: 30 });
        if (!thrall) return;
        await destroyThrall(thrall, "caster");
        const lasting = Number(caster.level ?? 1) >= 16;
        await caster.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Grave.WingsName"),
                img: "icons/commodities/biological/wing-bat-pink.webp",
                system: {
                    slug: `${MOD}-wings-of-bone-and-sinew`,
                    description: { value: `<p>${t("Grave.WingsText")}</p>` },
                    duration: lasting ? { value: -1, unit: "unlimited", expiry: null, sustained: false } : { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
                    tokenIcon: { show: true },
                    rules: [{ key: "BaseSpeed", selector: "fly", value: 30 }],
                },
            },
        ]);
    },
    async "osteo-armaments"(caster, token) {
        if (Number(caster.level ?? 1) < 8) return;
        const near = thrallsOf(caster).filter((tok) => feetApart(tok, token) <= 5);
        if (!near.length || !(await confirmDialog({ title: t("Grave.OsteoTitle"), content: t("Grave.OsteoAsk") }))) return;
        const thrall = await pickThrall(caster, { near: token, range: 5 });
        if (thrall) await destroyThrall(thrall, "caster");
    },
    async amalgamate(caster, token) {
        const first = await pickThrall(caster, { near: token, range: 30, hint: t("Grave.ClickThrallN", { n: 1, count: 2 }) });
        if (!first) return;
        const second = await pickThrall(caster, { near: [first], range: 5, exclude: [first.id], hint: t("Grave.ClickThrallN", { n: 2, count: 2 }) });
        if (!second || feetApart(token, second) > 30) {
            if (second) ui.notifications.warn(t("Grave.NoThrallInRange", { range: 30 }));
            return;
        }
        const point = { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y) };
        await destroyThrall(first, "caster");
        await destroyThrall(second, "caster");
        await createThrallsAt(caster, [point], {
            size: "lg",
            name: t("Grave.Amalgamation"),
            variant: "amalgamation",
            sourceName: t("Grave.AmalgamateName"),
            spec: { speed: 25, reach: 10 },
            damageBonus: Number(caster.level ?? 1),
        });
    },
    async "instant-army"(caster, token) {
        const art = await thrallArt(grimFascinationOf(caster));
        const points = await placeThralls({ count: 20, img: art.token, casterToken: token, range: 120 });
        if (points.length) await createThrallsAt(caster, points, { sourceName: t("Grave.InstantArmy"), art });
    },
    async "instinctual-creation"(caster, token) {
        await instinctualCreation(caster, token);
    },
    async "inevitable-return"(caster, token) {
        const art = await thrallArt(grimFascinationOf(caster));
        const points = await placeThralls({ count: 1, img: art.token, casterToken: token, range: 30, allowOccupied: true });
        if (points.length) await createThrallsAt(caster, points, { sourceName: t("Grave.InevitableReturn"), art });
    },
    async "collateral-reinforcement"(caster) {
        const thralls = thrallsOf(caster);
        if (!thralls.length) return;
        await asGM({ action: "necCollateral", tokens: thralls.map((tok) => tok.uuid), caster: caster.uuid });
        await postNote(t("Grave.Collateral", { count: thralls.length }), { actor: caster });
    },
    async "march-of-the-dead"(caster, token) {
        await foundry.applications.api.DialogV2.prompt({
            window: { title: t("Grave.MarchTitle") },
            content: `<p>${t("Grave.MarchWait")}</p>`,
            ok: { label: t("Grave.MarchDone") },
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        await marchOfTheDead(caster, token);
    },
};

onGM("necHeal", async ({ actor, amount }) => {
    const doc = await fromUuid(actor);
    return doc ? healActor(doc, amount) : 0;
});

onGM("necCollateral", async ({ tokens, caster }) => {
    for (const uuid of tokens) {
        const tok = await fromUuid(uuid);
        if (!tok?.actor) continue;
        await tok.actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Grave.CollateralName"),
                img: "icons/svg/shield.svg",
                system: {
                    slug: `${MOD}-collateral-reinforcement`,
                    description: { value: `<p>${t("Grave.CollateralText")}</p>` },
                    duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
                    tokenIcon: { show: true },
                    rules: [
                        { key: "Immunity", type: "area-damage" },
                        { key: "Immunity", type: "splash-damage" },
                    ],
                    context: { origin: { actor: caster, token: null, item: null, spellcasting: null, rollOptions: [] }, target: { actor: tok.actor.uuid, token: tok.uuid }, roll: null },
                },
            },
        ]);
    }
    return true;
});

/** Instinctual Creation: two thralls in spaces adjacent to you */
async function instinctualCreation(caster, token) {
    const art = await thrallArt(grimFascinationOf(caster));
    const points = await placeThralls({ count: 2, img: art.token, casterToken: token, range: 5 });
    if (points.length) await createThrallsAt(caster, points, { sourceName: t("Grave.InstinctualCreation"), art });
}

onAsk("instinctualCreation", async (data) => {
    const caster = await fromUuid(data.caster);
    if (!caster) return false;
    if (!(await confirmDialog({ title: t("Grave.InstinctualCreation"), content: t("Grave.InstinctualAsk") }))) return false;
    await instinctualCreation(caster, tokenOfActor(caster));
    return true;
});

/** March of the Dead: enemies adjacent to three or more of your thralls save or are encumbered and slowed 1 */
export async function marchOfTheDead(caster, casterToken) {
    const scene = casterToken?.parent ?? canvas.scene;
    const thralls = thrallsOf(caster, scene);
    const dc = casterSpellStats(caster).dc;
    const hit = [...(scene?.tokens ?? [])].filter((tok) => tok.actor && !thrallInfoOf(tok) && isEnemyOf(caster, tok.actor) && thralls.filter((th) => feetApart(th, tok) <= 5).length >= 3);
    const results = [];
    for (const tok of hit) {
        const degree = await rollFortitude(tok, dc, ["area-effect", "inflicts:encumbered", "inflicts:slowed"]);
        if (degree !== null && degree <= 1) {
            const duration = { value: 1, unit: "rounds", expiry: "turn-start", sustained: false, casterTurn: true };
            for (const [slug, value] of [["encumbered", null], ["slowed", 1]]) {
                await addCondition({ actor: tok.actor, token: tok, sourceName: t("Grave.MarchTitle"), origin: caster, originToken: casterToken, slug, uuid: conditionUuid(slug), name: game.pf2e?.ConditionManager?.getCondition?.(slug)?.name ?? slug, img: "icons/svg/downgrade.svg", value, duration });
            }
        }
        results.push(`${esc(tok.name)}: ${degreeName(degree)}`);
    }
    await postNote(results.length ? t("Grave.MarchResults", { results: results.join(", ") }) : t("Grave.MarchNone"), { actor: caster });
}

/* -------------------------------------------- */
/*  Strikes: Draining Strike, Bind Heroic Spirit */
/* -------------------------------------------- */

function isStrikeAttack(message) {
    const ctx = message?.flags?.pf2e?.context;
    if (ctx?.type !== "attack-roll") return false;
    const options = ctx.options ?? [];
    return options.includes("action:strike") || ["weapon", "melee"].includes(message.item?.type) || options.some((o) => String(o).startsWith("item:category:"));
}

function hasEffect(actor, uuid, slug) {
    return (actor?.itemTypes?.effect ?? []).some((e) => e.sourceId === uuid || e.flags?.core?.sourceId === uuid || e.system?.slug === slug || slugOf(e) === slug);
}

async function onStrikeMine(message) {
    const caster = message.actor;
    const ctx = message.flags?.pf2e?.context ?? {};
    const outcome = ctx.outcome;
    const targetToken = ctx.target?.token ? await fromUuid(ctx.target.token) : null;
    const casterToken = message.token ?? tokenOfActor(caster);
    // Draining Strike: on a success, destroy thralls within 10 feet of you or the target
    if ((ctx.options ?? []).includes("draining-strike") && ["success", "criticalSuccess"].includes(outcome)) {
        const feat = (caster.itemTypes?.feat ?? []).find((i) => slugOf(i) === "draining-strike");
        const count = Math.max(1, Number(feat?.flags?.pf2e?.rulesSelections?.drainingStrike ?? 1) || 1);
        const near = [casterToken, targetToken].filter(Boolean);
        const chosen = await pickThralls(caster, { count, near, range: 10 });
        for (const thrall of chosen) await destroyThrall(thrall, "caster");
        if (chosen.length) await caster.setFlag(MOD, "drainingHeal", { attack: message.id, at: Date.now() });
        else await postNote(t("Grave.DrainingNone"), { actor: caster });
    }
    // Bind Heroic Spirit: a critical hit lets you create a thrall adjacent to the target
    if (outcome === "criticalSuccess" && targetToken && hasEffect(caster, EFFECTS.bindHeroicSpirit, "spell-effect-bind-heroic-spirit")) {
        if (await confirmDialog({ title: t("Grave.HeroicTitle"), content: t("Grave.HeroicAsk", { target: esc(targetToken.name) }) })) {
            const art = await thrallArt(grimFascinationOf(caster));
            const points = await placeThralls({ count: 1, img: art.token, casterToken: targetToken, range: 5 });
            if (points.length) await createThrallsAt(caster, points, { sourceName: t("Grave.HeroicTitle"), art });
        }
    }
}

/** Draining Strike's damage: heal the spirit damage dealt */
async function drainingDamage(message) {
    const caster = message.actor;
    const pending = caster?.getFlag?.(MOD, "drainingHeal");
    if (!pending || Date.now() - (pending.at ?? 0) > 120_000) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (!(ctx.options ?? []).includes("draining-strike")) return;
    let spirit = 0;
    for (const roll of message.rolls ?? []) for (const inst of roll.instances ?? []) if (inst.type === "spirit") spirit += inst.total ?? 0;
    await caster.unsetFlag(MOD, "drainingHeal");
    if (spirit > 0) {
        const healed = await asGM({ action: "necHeal", actor: caster.uuid, amount: spirit });
        await postNote(t("Grave.DrainingHeal", { caster: esc(caster.name), healed: healed ?? 0 }), { actor: caster });
    }
}

/* -------------------------------------------- */
/*  Thrall Charge, Bony Barrage, ongoing thralls */
/* -------------------------------------------- */

/** GM: a thrall's Strike under Thrall Charge (destroy it if chosen; the effect lasts one Strike) */
async function thrallChargeStrike(message) {
    const actor = message.actor;
    const token = message.token ?? tokenOfActor(actor);
    if (!token || !thrallInfoOf(token)) return;
    const effect = (actor.itemTypes?.effect ?? []).find((e) => e.sourceId === EFFECTS.thrallCharge || slugOf(e) === "spell-effect-thrall-charge");
    if (!effect) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    const miss = ctx.type === "attack-roll" && ["failure", "criticalFailure"].includes(ctx.outcome);
    if (ctx.type === "damage-roll" || miss) {
        const destroy = (ctx.options ?? []).includes("thrall-charge:destroy-thrall:yes") || Object.values(effect.flags?.pf2e?.rulesSelections ?? {}).includes("yes");
        await effect.delete().catch(() => {});
        if (destroy && ctx.type === "damage-roll") setTimeout(() => destroyThrall(token, "caster"), 500);
    }
}

/** GM: Bony Barrage's bone armor, once its cone is on the map */
export async function onRegionCreated(region) {
    if (!on() || !isActiveGM()) return;
    const messageId = region.flags?.pf2e?.messageId;
    const message = messageId ? game.messages.get(messageId) : null;
    const plan = message?.flags?.[MOD]?.thrallUse;
    if (!plan?.boneArmor) return;
    const caster = message.actor;
    const inside = (tok) => {
        const c = centerOf(tok);
        try {
            if (region.object?.testPoint) return region.object.testPoint(c, 0);
            if (region.polygonTree?.testPoint) return region.polygonTree.testPoint(c);
        } catch {
            /* fall through */
        }
        return false;
    };
    const second = thrallsOf(caster, region.parent).find((tok) => tok.id !== plan.tokenId && inside(tok));
    if (!second) {
        await postNote(t("Grave.BoneArmorNone"), { actor: caster });
        return;
    }
    await destroyThrall(second, "caster");
    const casterToken = message.token ?? tokenOfActor(caster);
    const protectedTokens = [casterToken, ...[...(region.parent?.tokens ?? [])].filter((tok) => tok.actor && tok !== casterToken && !thrallInfoOf(tok) && !isEnemyOf(caster, tok.actor) && inside(tok))].filter(Boolean);
    for (const tok of protectedTokens) await addEffectFromUuid(tok.actor, EFFECTS.bonyBarrage, { origin: caster, originToken: casterToken, token: tok, item: spellOf(message) });
    await postNote(t("Grave.BoneArmor", { names: protectedTokens.map((tok) => esc(tok.name)).join(", ") }), { actor: caster });
}

/** GM: an enemy Strikes within 10 feet of a skeletal lancer: 5 piercing damage (once per Strike) */
async function skeletalLancers(message) {
    const attacker = message.actor;
    const attackerToken = message.token ?? tokenOfActor(attacker);
    if (!attackerToken || thrallInfoOf(attackerToken)) return;
    const lancers = [...(attackerToken.parent?.tokens ?? [])].filter((tok) => thrallInfoOf(tok)?.variant === "skeletal-lancers");
    for (const lancer of lancers) {
        const caster = fromUuidSync(thrallInfoOf(lancer).caster);
        if (!caster || !isEnemyOf(caster, attacker)) continue;
        if (feetApart(lancer, attackerToken) > 10) continue;
        await rollAndApply("5[piercing]", attackerToken, { origin: caster, flavor: t("Grave.LancerFlavor") });
        return;
    }
}

/** GM: an enemy ends its turn within reach of bloody tendrils: basic Reflex or bludgeoning damage */
export async function onEndTurn(combatant) {
    if (!on() || !isActiveGM()) return;
    const token = combatant?.token ?? null;
    const actor = combatant?.actor ?? token?.actor;
    if (!token || !actor || thrallInfoOf(token)) return;
    const tendrils = [...(token.parent?.tokens ?? [])].filter((tok) => thrallInfoOf(tok)?.variant === "bloody-tendrils");
    const byCaster = new Map();
    for (const tendril of tendrils) {
        const info = thrallInfoOf(tendril);
        const caster = fromUuidSync(info.caster);
        if (!caster || !isEnemyOf(caster, actor) || feetApart(tendril, token) > 10) continue;
        if (!byCaster.has(caster.id)) byCaster.set(caster.id, { caster, info });
    }
    for (const { caster, info } of byCaster.values()) {
        const rank = Number(info.rank ?? 3);
        const dice = 1 + Math.max(0, Math.floor((rank - 3) / 3));
        const dc = Number(info.dc) || casterSpellStats(caster).dc;
        const degree = await rollSave(token, "reflex", dc, ["damaging-effect"]);
        const mult = [2, 1, 0.5, 0][degree ?? 1];
        if (mult > 0) await rollAndApply(`${dice}d12[bludgeoning]`, token, { origin: caster, flavor: t("Grave.TendrilFlavor", { result: degreeName(degree) }), mult });
        else await postNote(t("Grave.TendrilMiss", { target: esc(token.name) }), { actor: caster });
    }
}

/* -------------------------------------------- */
/*  Hooks from main.js                          */
/* -------------------------------------------- */

/** The author's client */
export async function onCreateMine(message) {
    if (!on()) return;
    const plan = message.flags?.[MOD]?.thrallUse;
    if (plan && isSpellCastMessage(message)) await afterThrallSpell(message, plan).catch((err) => warn("Thrall spell", err));
    const caster = message.actor;
    if (!caster) return;
    if (isUseCard(message)) {
        const fn = FEAT_USES[slugOf(message.item)];
        if (fn) await fn(caster, message.token ?? tokenOfActor(caster), message).catch((err) => warn(`Necromancer ${slugOf(message.item)}`, err));
    }
    if (caster.type === "character" && isStrikeAttack(message)) await onStrikeMine(message).catch((err) => warn("Necromancer Strike", err));
    if (message.flags?.pf2e?.context?.type === "damage-roll") await drainingDamage(message).catch((err) => warn("Draining Strike", err));
}

/** The GM's client */
export async function onCreateGM(message) {
    if (!on()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type === "initiative") {
        const actor = message.actor;
        if (actor && hasFeat(actor, "instinctual-creation")) askOwner(actor, { kind: "instinctualCreation", caster: actor.uuid }, 120_000).catch(() => {});
    }
    if (isStrikeAttack(message)) await skeletalLancers(message).catch((err) => warn("Skeletal Lancers", err));
    if (["attack-roll", "damage-roll"].includes(ctx.type)) await thrallChargeStrike(message).catch((err) => warn("Thrall Charge", err));
}

