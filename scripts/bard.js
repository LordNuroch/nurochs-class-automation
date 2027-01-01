/**
 * Bard
 *
 * Composition follow-ups (the spellshape is toggled on the spellcasting entry, or its card posted, then the anthem cast):
 * - Courageous Advance, Courageous Assault, Courageous Onslaught (and Shared Assault on a critical hit): the bard picks
 *   an ally the anthem reaches; that ally's player is asked to Stride and/or make the melee Strike with their reaction.
 * - Defensive Coordination (Rallying Anthem): the bard Raises a Shield and one ally is asked to.
 * - Vigorous Anthem: the bard and everyone the anthem reaches get its temporary Hit Points.
 * - Directed Audience, In Tune, Chorus Companion: the composition's area is asked for (emanation or cone, and where it
 *   spreads from) before General Automation places it.
 * - Call and Response: the chosen ally gets a "Respond" button that extends the composition by 1 round.
 * - Triumphant Inspiration: after a melee critical hit, cast a 1-action composition cantrip.
 * - Effortless Concentration: at the start of the turn, one spell is Sustained for free.
 *
 * Muses and daily choices: Versatile Signature and Esoteric Polymath (with Eclectic Polymath) after Rest for the Night;
 * Masquerade of Seasons Stance's resistance; Inspirational Focus refilling the pool when you Refocus.
 *
 * Other feats: Bestial Snarling, Combat Reading, Infectious Joke, Misdirecting Composition, Helt's Spelldance,
 * True Hypercognition.
 */

import { MOD, warn, esc, isActiveGM, ctxOf, tokenOf, distanceBetween, isEnemyOf, onAsk, onGM, askOwner, asGM, postNote, addCondition, conditionUuid, effectContext, addEffectFromUuid, roundKey, recallSkillsFor, recallAll, recallCountOf } from "./core.js";
import { hasFeat, slugOf, spellOf, isSpellCastMessage } from "./necromancer.js";

const GEN = "nurochs-general-automations";
const REACT = "pf2e-shield-block-prompt";
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Bard.${key}`, data) : game.i18n.localize(`${MOD}.Bard.${key}`));
const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return true;
    }
};
export const on = (key) => setting("enabled") !== false && setting(key) !== false;
const DialogV2 = () => foundry.applications?.api?.DialogV2 ?? null;
const reactApi = () => (game.modules.get(REACT)?.active ? game.modules.get(REACT).api ?? null : null);
const genApi = () => (game.modules.get(GEN)?.active ? game.modules.get(GEN).api ?? null : null);
const docOf = (tok) => tok?.document ?? tok ?? null;
const OFF_GUARD = "Compendium.pf2e.conditionitems.Item.AJh5ex99aV6VTggg";
export const EFFECTS = {
    vigorous: "Compendium.pf2e.feat-effects.Item.7AzGhIOx4Df5Cicr",
    helt: "Compendium.pf2e.feat-effects.Item.GAtTLwi0JIOg3Htq",
};
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

/** Feats this file carries out, so General Automation leaves their cards alone */
export const HANDLED = [
    "courageous-advance", "courageous-assault", "courageous-onslaught", "defensive-coordination", "vigorous-anthem",
    "call-and-response", "triumphant-inspiration", "effortless-concentration", "masquerade-of-seasons-stance",
    "bestial-snarling", "combat-reading", "infectious-joke", "misdirecting-composition", "helts-spelldance", "true-hypercognition",
];

export function isBard(actor) {
    if (!actor) return false;
    const cls = actor.class?.slug ?? slugOf(actor.class);
    if (cls === "bard") return true;
    return (actor.itemTypes?.feat ?? []).some((f) => ["muses", "composition-spells"].includes(slugOf(f)));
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
onGM("bardSpend", async ({ actor, what }) => {
    const doc = fromUuidSync(actor);
    const api = reactApi();
    if (doc && api?.markReactionUsed) await Promise.resolve(api.markReactionUsed(doc, "general", what)).catch(() => {});
    return true;
});

function degreeOf(total, dc, die) {
    let d = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) d = Math.min(3, d + 1);
    else if (die === 1) d = Math.max(0, d - 1);
    return d;
}
const dieOf = (roll) => roll?.dice?.[0]?.total ?? roll?.terms?.[0]?.total ?? null;

async function wait(opts) {
    return DialogV2()?.wait({ rejectClose: false, modal: false, ...opts }).catch(() => null);
}

const visibleName = (tok) => (tok?.playersCanSeeName === false && !game.user.isGM ? t("Unknown") : tok?.name ?? "");

/* -------------------------------------------- */
/*  Spellshapes and the composition just cast   */
/* -------------------------------------------- */

const SPELLSHAPES = ["courageous-advance", "courageous-assault", "courageous-onslaught", "defensive-coordination", "vigorous-anthem", "call-and-response", "in-tune", "harmonize"];

/** The bard posted a spellshape's card: it applies to the next spell they cast (within two minutes) */
async function rememberSpellshape(actor, slug) {
    const pending = (actor.getFlag(MOD, "bard")?.spellshapes ?? []).filter((p) => Date.now() - p.at < 120_000 && p.slug !== slug);
    await actor.setFlag(MOD, "bard", { ...(actor.getFlag(MOD, "bard") ?? {}), spellshapes: [...pending, { slug, at: Date.now() }] });
}

/** The spellshapes on this cast: toggled on the spellcasting entry, or posted just before */
export function spellshapesOf(message, actor) {
    const out = new Set();
    const options = [...(message?.flags?.pf2e?.origin?.rollOptions ?? []), ...(ctxOf(message)?.options ?? [])];
    for (const o of options) {
        const m = String(o).match(/^(?:origin:)?spellshape:([a-z0-9-]+)$/);
        if (m) out.add(m[1]);
    }
    for (const [key, value] of Object.entries(actor?.rollOptions?.all ?? {})) {
        const m = key.match(/^spellshape:([a-z0-9-]+)$/);
        if (m && value) out.add(m[1]);
    }
    for (const p of actor?.getFlag?.(MOD, "bard")?.spellshapes ?? []) if (Date.now() - p.at < 120_000) out.add(p.slug);
    return out;
}

async function clearSpellshapes(actor) {
    const state = actor.getFlag(MOD, "bard") ?? {};
    if (state.spellshapes?.length) await actor.setFlag(MOD, "bard", { ...state, spellshapes: [] });
}

const isComposition = (spell) => (spell?.system?.traits?.value ?? []).includes("composition");

/** Allies (and the bard) who got this composition's effect from this bard; waits briefly for it to arrive */
export async function affectedBy(bard, spellSlug, { timeout = 4000, radius = 60 } = {}) {
    const match = (e) => {
        const slug = e.slug ?? e.system?.slug ?? "";
        const name = String(e.name ?? "").toLowerCase();
        if (!slug.includes(spellSlug) && !name.includes(spellSlug.replace(/-/g, " "))) return false;
        const origin = e.system?.context?.origin?.actor ?? e.origin?.uuid ?? null;
        return !origin || origin === bard.uuid;
    };
    const scan = () => (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && !isEnemyOf(bard, tok.actor) && (tok.actor.itemTypes?.effect ?? []).some(match));
    let found = scan();
    let stableSince = Date.now();
    const start = Date.now();
    while (Date.now() - start < timeout) {
        await new Promise((r) => setTimeout(r, 250));
        const now = scan();
        if (now.length !== found.length) {
            found = now;
            stableSince = Date.now();
        } else if (found.length && Date.now() - stableSince >= 750) break;
    }
    if (found.length) return found;
    // No effect turned up: allies within the emanation
    const mine = docOf(tokenOf(bard));
    return (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && !isEnemyOf(bard, tok.actor) && (!mine || distanceBetween(mine, tok) <= radius));
}

/** The bard's client: a spell they just cast */
async function onCast(message) {
    const spell = spellOf(message);
    const bard = message.actor ?? spell?.actor;
    if (!spell || !bard || !isBard(bard)) return;
    const slug = slugOf(spell);
    const shapes = spellshapesOf(message, bard);
    const anthem = slug === "courageous-anthem";
    const rallying = slug === "rallying-anthem";
    const work = [];
    if (on("bardFollowUps") && anthem) {
        if (shapes.has("vigorous-anthem") && hasFeat(bard, "vigorous-anthem")) work.push(() => vigorous(bard, message));
        const kind = shapes.has("courageous-onslaught") && hasFeat(bard, "courageous-onslaught") ? "onslaught"
            : shapes.has("courageous-assault") && hasFeat(bard, "courageous-assault") ? "assault"
                : shapes.has("courageous-advance") && hasFeat(bard, "courageous-advance") ? "advance" : null;
        if (kind) work.push(() => followUp(bard, message, kind));
    }
    if (on("bardFollowUps") && rallying && shapes.has("defensive-coordination") && hasFeat(bard, "defensive-coordination")) work.push(() => defensiveCoordination(bard, message));
    if (on("bardCallResponse") && isComposition(spell) && shapes.has("call-and-response") && hasFeat(bard, "call-and-response")) work.push(() => callAndResponse(bard, message, spell));
    if (shapes.size) await clearSpellshapes(bard);
    for (const fn of work) await fn().catch((err) => warn("Bard spellshape", err));
}

/* -------------------------------------------- */
/*  Courageous Advance / Assault / Onslaught    */
/* -------------------------------------------- */

const FOLLOW = {
    advance: { feat: "courageous-advance", steps: ["stride"] },
    assault: { feat: "courageous-assault", steps: ["strike"] },
    onslaught: { feat: "courageous-onslaught", steps: ["stride", "strike"] },
    coordination: { feat: "defensive-coordination", steps: ["shield"] },
};

/** The bard picks one ally (from those the composition reached) */
export async function pickAlly(bard, tokens, { title, intro }) {
    const choices = tokens.filter((tok) => tok.actor && tok.actor !== bard);
    if (!choices.length) return null;
    const rows = choices.map((tok) => {
        const spent = !reactionLeft(tok.actor);
        return { action: tok.id, label: spent ? t("Follow.Spent", { name: tok.name }) : tok.name, callback: () => tok.uuid };
    });
    return wait({
        window: { title, icon: "fa-solid fa-music" },
        classes: ["pnca-prompt"],
        content: `<p>${esc(intro)}</p>`,
        buttons: [...rows, { action: "none", label: t("Follow.NoOne"), callback: () => null }],
    });
}

async function followUp(bard, message, kind) {
    const spec = FOLLOW[kind];
    const feat = (bard.itemTypes?.feat ?? []).find((f) => slugOf(f) === spec.feat);
    const allies = await affectedBy(bard, "courageous-anthem");
    const pick = await pickAlly(bard, allies, { title: feat?.name ?? "", intro: t(`Follow.Pick.${kind}`) });
    const tok = pick ? fromUuidSync(pick) : null;
    if (!tok?.actor) return null;
    const answer = await askOwner(tok.actor, { kind: "bardFollow", actor: tok.actor.uuid, token: tok.uuid, bard: bard.uuid, feat: feat?.name ?? "", steps: spec.steps }, 180_000).catch(() => null);
    if (!answer || answer.declined) {
        await postNote(`<p>${esc(t("Follow.Declined", { name: tok.name, feat: feat?.name ?? "" }))}</p>`, { actor: bard });
        return null;
    }
    await asGM({ action: "bardSpend", actor: tok.actor.uuid, what: feat?.name ?? "" });
    await postNote(`<div class="nga-note-title">${esc(feat?.name ?? "")}</div><ul class="nga-lines"><li>${esc(t("Follow.Did", { name: tok.name, what: answer.label }))}</li></ul>`, { actor: bard });
    // Shared Assault: a critical hit lets another ally the anthem reaches Strike too (not a third)
    if (answer.crit && ["assault", "onslaught"].includes(kind) && hasFeat(bard, "shared-assault") && on("bardFollowUps")) {
        const others = allies.filter((x) => x.uuid !== tok.uuid);
        const second = await pickAlly(bard, others, { title: t("Follow.Shared"), intro: t("Follow.SharedPick", { name: tok.name }) });
        const tok2 = second ? fromUuidSync(second) : null;
        if (tok2?.actor) {
            const again = await askOwner(tok2.actor, { kind: "bardFollow", actor: tok2.actor.uuid, token: tok2.uuid, bard: bard.uuid, feat: t("Follow.Shared"), steps: ["strike"] }, 180_000).catch(() => null);
            if (again && !again.declined) {
                await asGM({ action: "bardSpend", actor: tok2.actor.uuid, what: t("Follow.Shared") });
                await postNote(`<p>${esc(t("Follow.Did", { name: tok2.name, what: again.label }))}</p>`, { actor: bard });
            }
        }
    }
    return answer;
}

function meleeStrikes(actor) {
    return (actor?.system?.actions ?? []).filter((a) => a.type === "strike" && a.ready !== false && a.variants?.length && !a.item?.isRanged && !(a.options ?? []).includes?.("ranged"));
}

/** The ally's screen: Stride and/or melee Strike, or Raise a Shield, as their reaction */
onAsk("bardFollow", async ({ actor, bard, feat, steps }) => {
    const me = fromUuidSync(actor);
    const bardDoc = fromUuidSync(bard);
    if (!me) return null;
    const canReact = reactionLeft(me);
    const lines = steps.map((s) => `<li>${esc(t(`Follow.Step.${s}`))}</li>`).join("");
    const buttons = [];
    let result = { label: "", crit: false };
    if (!canReact) {
        await wait({ window: { title: feat, icon: "fa-solid fa-music" }, content: `<p>${esc(t("Follow.NoReaction"))}</p>`, buttons: [{ action: "ok", label: t("Follow.Ok"), default: true, callback: () => true }] });
        return { declined: true };
    }
    const intro = `<p><strong>${esc(t("Follow.Intro", { bard: bardDoc?.name ?? "", feat }))}</strong></p><ul class="nga-lines">${lines}</ul>`;
    const done = [];
    for (const step of steps) {
        if (step === "stride") {
            const go = await wait({ window: { title: feat, icon: "fa-solid fa-person-running" }, classes: ["pnca-prompt"], content: intro, buttons: [{ action: "stride", label: t("Follow.Stride"), default: true, callback: () => true }, { action: "no", label: t("Follow.Not"), callback: () => false }] });
            if (!go) return done.length ? { label: done.join(", "), crit: false } : { declined: true };
            done.push(t("Follow.Strode"));
        } else if (step === "strike") {
            const strikes = meleeStrikes(me).slice(0, 5);
            buttons.length = 0;
            for (const s of strikes) buttons.push({ action: `s${buttons.length}`, label: t("Follow.StrikeWith", { weapon: s.label ?? s.item?.name ?? "" }), callback: () => s });
            buttons.push({ action: "no", label: t("Follow.Not"), callback: () => null });
            const strike = await wait({ window: { title: feat, icon: "fa-solid fa-sword" }, classes: ["pnca-prompt"], content: done.length ? `<p>${esc(t("Follow.ThenStrike"))}</p>` : intro, buttons });
            if (!strike) return done.length ? { label: done.join(", "), crit: false } : { declined: true };
            let roll = null;
            try {
                roll = await strike.variants[0].roll({ event: new MouseEvent("click") });
            } catch (err) {
                warn("Bard follow-up Strike", err);
            }
            const degree = typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll?.options?.degreeOfSuccess;
            result.crit = degree === 3;
            done.push(t("Follow.StrikeWith", { weapon: strike.label ?? strike.item?.name ?? "" }));
        } else if (step === "shield") {
            const hasShield = !!(me.heldShield || me.attributes?.shield?.itemId || me.system?.attributes?.shield?.itemId);
            if (!hasShield) {
                await wait({ window: { title: feat, icon: "fa-solid fa-shield" }, content: `<p>${esc(t("Follow.NoShield"))}</p>`, buttons: [{ action: "ok", label: t("Follow.Ok"), default: true, callback: () => true }] });
                return { declined: true };
            }
            const go = await wait({ window: { title: feat, icon: "fa-solid fa-shield" }, content: intro, buttons: [{ action: "raise", label: t("Follow.Raise"), default: true, callback: () => true }, { action: "no", label: t("Follow.Not"), callback: () => false }] });
            if (!go) return { declined: true };
            await raiseShield(me);
            done.push(t("Follow.Raised"));
        }
    }
    result.label = done.join(", ");
    return result;
});

async function raiseShield(actor) {
    try {
        const fn = game.pf2e?.actions?.raiseAShield ?? null;
        if (fn) return await fn({ actors: [actor] });
        return await game.pf2e?.actions?.get?.("raise-a-shield")?.use?.({ actors: [actor] });
    } catch (err) {
        warn("Raise a Shield", err);
    }
    return null;
}

async function defensiveCoordination(bard, message) {
    const feat = (bard.itemTypes?.feat ?? []).find((f) => slugOf(f) === "defensive-coordination");
    if (bard.heldShield || bard.attributes?.shield?.itemId) await raiseShield(bard);
    const allies = await affectedBy(bard, "rallying-anthem");
    const pick = await pickAlly(bard, allies, { title: feat?.name ?? "", intro: t("Follow.Pick.coordination") });
    const tok = pick ? fromUuidSync(pick) : null;
    if (!tok?.actor) return;
    const answer = await askOwner(tok.actor, { kind: "bardFollow", actor: tok.actor.uuid, token: tok.uuid, bard: bard.uuid, feat: feat?.name ?? "", steps: ["shield"] }, 180_000).catch(() => null);
    if (!answer || answer.declined) return;
    await asGM({ action: "bardSpend", actor: tok.actor.uuid, what: feat?.name ?? "" });
    await postNote(`<p>${esc(t("Follow.Did", { name: tok.name, what: answer.label }))}</p>`, { actor: bard });
    void message;
}

/** Vigorous Anthem: the bard and everyone the anthem reached get the temporary Hit Points */
async function vigorous(bard, message) {
    const tokens = await affectedBy(bard, "courageous-anthem");
    const mine = tokenOf(bard);
    const all = [...new Set([docOf(mine), ...tokens].filter(Boolean))];
    await asGM({ action: "bardVigorous", bard: bard.uuid, tokens: all.map((tk) => tk.uuid), item: message.item?.uuid ?? null });
    await postNote(`<p>${esc(t("Vigorous.Done", { n: 3 + (bard.system?.abilities?.cha?.mod ?? 0), names: all.map((tk) => tk.name).join(", ") }))}</p>`, { actor: bard });
}
onGM("bardVigorous", async ({ bard, tokens }) => {
    const origin = fromUuidSync(bard);
    for (const uuid of tokens) {
        const tok = fromUuidSync(uuid);
        if (tok?.actor) await addEffectFromUuid(tok.actor, EFFECTS.vigorous, { origin, originToken: docOf(tokenOf(origin)), token: tok }).catch((err) => warn("Vigorous Anthem", err));
    }
    return true;
});

/* -------------------------------------------- */
/*  The composition's area                      */
/* -------------------------------------------- */

const emanationOf = (spell) => (spell?.system?.area?.type === "emanation" ? Number(spell.system.area.value) || 0 : 0);

/** Directed Audience: a cone 10 feet larger, no more than twice the emanation */
export const coneFor = (radius) => Math.min(radius + 10, radius * 2);

/** The bard's client, before the card is posted: will the area be asked for? */
export function onPreCreate(message) {
    if (!on("bardAreas") || !isSpellCastMessage(message)) return;
    const spell = spellOf(message);
    const bard = message.actor ?? spell?.actor;
    if (!isComposition(spell) || !emanationOf(spell) || !isBard(bard)) return;
    const shapes = spellshapesOf(message, bard);
    const choice = hasFeat(bard, "directed-audience") || (shapes.has("in-tune") && hasFeat(bard, "in-tune")) || (hasFeat(bard, "chorus-companion") && companionOf(bard));
    if (choice) message.updateSource({ [`flags.${MOD}.areaPending`]: true });
}

function companionOf(bard) {
    return (canvas?.scene?.tokens ?? []).find((tok) => tok.actor?.type === "familiar" ? false : tok.actor?.isOfType?.("character", "npc") && tok.actor?.traits?.has?.("minion") && (tok.actor?.master === bard || tok.actor?.system?.master?.id === bard.id || tok.actor?.flags?.pf2e?.master?.id === bard.id)) ?? null;
}

async function askArea(message) {
    if (!message.flags?.[MOD]?.areaPending || message.flags?.[MOD]?.areaShape) return;
    const spell = spellOf(message);
    const bard = message.actor ?? spell?.actor;
    const radius = emanationOf(spell);
    const shapes = spellshapesOf(message, bard);
    const mine = docOf(tokenOf(bard));
    const origins = [{ uuid: "", name: t("Area.Me") }];
    if (shapes.has("in-tune") && hasFeat(bard, "in-tune")) {
        for (const tok of canvas?.scene?.tokens ?? []) {
            if (!tok.actor || tok.actor === bard || isEnemyOf(bard, tok.actor) || (mine && distanceBetween(mine, tok) > 60)) continue;
            origins.push({ uuid: tok.uuid, name: tok.name });
        }
    }
    const companion = hasFeat(bard, "chorus-companion") ? companionOf(bard) : null;
    if (companion && (!mine || distanceBetween(mine, companion) <= 30) && !origins.some((o) => o.uuid === companion.uuid)) origins.push({ uuid: companion.uuid, name: t("Area.Companion", { name: companion.name }) });
    const cone = hasFeat(bard, "directed-audience");
    const content = `<p>${esc(t("Area.Intro", { spell: spell?.name ?? "" }))}</p>
${cone ? `<div class="form-group"><label>${esc(t("Area.Shape"))}</label><select name="shape"><option value="emanation">${esc(t("Area.Emanation", { n: radius }))}</option><option value="cone">${esc(t("Area.Cone", { n: coneFor(radius) }))}</option></select></div>` : ""}
${origins.length > 1 ? `<div class="form-group"><label>${esc(t("Area.From"))}</label><select name="from">${origins.map((o) => `<option value="${esc(o.uuid)}">${esc(o.name)}</option>`).join("")}</select></div>` : ""}`;
    const answer = await wait({
        window: { title: spell?.name ?? "", icon: "fa-solid fa-music" },
        content,
        buttons: [
            { action: "go", label: t("Area.Place"), default: true, callback: (_e, button) => ({ shape: button.form.querySelector('[name="shape"]')?.value ?? "emanation", from: button.form.querySelector('[name="from"]')?.value ?? "" }) },
        ],
    });
    const shape = answer?.shape === "cone" ? { type: "cone", distance: coneFor(radius) } : {};
    if (answer?.from) shape.from = answer.from;
    await message.update({ [`flags.${MOD}.areaShape`]: { ...shape, decided: true } }).catch((err) => warn("Bard area", err));
}

/* -------------------------------------------- */
/*  Call and Response                           */
/* -------------------------------------------- */

async function callAndResponse(bard, message, spell) {
    if (!(spell.system?.traits?.value ?? []).includes("cantrip") || !/\b1 round\b/i.test(String(spell.system?.duration?.value ?? ""))) return;
    const slug = slugOf(spell);
    const allies = await affectedBy(bard, slug);
    const pick = await pickAlly(bard, allies, { title: t("Call.Title"), intro: t("Call.Pick", { spell: spell.name }) });
    const tok = pick ? fromUuidSync(pick) : null;
    if (!tok?.actor) return;
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: bard }),
        content: `<div class="nga-note pnca-call"><div class="nga-note-title">${esc(t("Call.Title"))}</div><p>${esc(t("Call.Card", { name: tok.name, spell: spell.name }))}</p></div>`,
        flags: { [MOD]: { call: { bard: bard.uuid, ally: tok.actor.uuid, token: tok.uuid, spell: slug, name: spell.name, at: Date.now() } } },
    });
}

/** The card's "Respond" button, for the chosen ally's owner (and the GM) */
export function onRender(message, html) {
    const data = message.flags?.[MOD]?.call;
    if (!data) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const box = root?.querySelector?.(".pnca-call");
    if (!box || box.querySelector(".pnca-call-foot")) return;
    const ally = fromUuidSync(data.ally);
    const foot = document.createElement("div");
    foot.className = "pnca-call-foot";
    if (data.responded) {
        foot.innerHTML = `<span class="nga-chip nga-chip-neutral">${esc(t("Call.Responded"))}</span>`;
    } else if (ally?.isOwner || game.user.isGM) {
        foot.innerHTML = `<button type="button" class="nga-save-button pnca-call-respond">${esc(t("Call.Respond"))}</button>`;
        foot.querySelector("button").addEventListener("click", async (event) => {
            event.preventDefault();
            event.currentTarget.disabled = true;
            await asGM({ action: "bardRespond", message: message.id });
        });
    } else {
        foot.innerHTML = `<span class="nga-chip nga-chip-neutral">${esc(t("Call.Waiting"))}</span>`;
    }
    box.append(foot);
}

onGM("bardRespond", async ({ message }) => {
    const msg = game.messages.get(message);
    const data = msg?.flags?.[MOD]?.call;
    if (!data || data.responded) return false;
    const n = await extendComposition(fromUuidSync(data.bard), data.spell, 1);
    await msg.update({ [`flags.${MOD}.call.responded`]: true });
    await postNote(`<p>${esc(t("Call.Extended", { spell: data.name, n }))}</p>`, { actor: fromUuidSync(data.bard) });
    return true;
});

/** Add rounds to every effect of this composition from this bard. Returns how many effects */
export async function extendComposition(bard, spellSlug, rounds) {
    let n = 0;
    for (const tok of canvas?.scene?.tokens ?? []) {
        for (const e of tok.actor?.itemTypes?.effect ?? []) {
            const slug = e.slug ?? e.system?.slug ?? "";
            const origin = e.system?.context?.origin?.actor ?? null;
            if (!slug.includes(spellSlug) || (origin && origin !== bard?.uuid)) continue;
            if (e.system?.duration?.unit !== "rounds") continue;
            await e.update({ "system.duration.value": (e.system.duration.value ?? 1) + rounds }).catch(() => {});
            n++;
        }
    }
    return n;
}

/* -------------------------------------------- */
/*  Triumphant Inspiration                      */
/* -------------------------------------------- */

function oneActionCompositionCantrips(bard) {
    return (bard.itemTypes?.spell ?? []).filter((s) => {
        const traits = s.system?.traits?.value ?? [];
        return traits.includes("composition") && traits.includes("cantrip") && String(s.system?.time?.value ?? "") === "1";
    });
}

async function triumphant(message) {
    const bard = message.actor;
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll" || ctx.outcome !== "criticalSuccess" || !isBard(bard) || !hasFeat(bard, "triumphant-inspiration")) return;
    const item = message.item;
    const melee = item ? (item.isMelee ?? !item.isRanged) : (ctx.options ?? []).includes("item:melee");
    if (!melee) return;
    const spells = oneActionCompositionCantrips(bard);
    if (!spells.length) return;
    const pick = await wait({
        window: { title: t("Triumphant.Title"), icon: "fa-solid fa-music" },
        classes: ["pnca-prompt"],
        content: `<p>${esc(t("Triumphant.Intro"))}</p>`,
        buttons: [...spells.map((s, i) => ({ action: `s${i}`, label: s.name, default: i === 0, callback: () => s })), { action: "no", label: t("Follow.Not"), callback: () => null }],
    });
    if (!pick) return;
    await castSpell(pick);
}

async function castSpell(spell) {
    try {
        const entry = spell.spellcasting ?? spell.actor?.spellcasting?.get?.(spell.system?.location?.value);
        if (entry?.cast) return await entry.cast(spell, { rank: spell.rank });
        return await spell.toMessage?.();
    } catch (err) {
        warn("Cast", err);
        return null;
    }
}

/* -------------------------------------------- */
/*  Effortless Concentration                    */
/* -------------------------------------------- */

/** GM: a bard's turn begins; one spell can be Sustained for free */
export async function onStartTurn(combatant) {
    const bard = combatant?.actor;
    if (!isActiveGM() || !on("bardEffortless") || !isBard(bard) || !hasFeat(bard, "effortless-concentration")) return;
    const reminders = genApi()?.turns?.sustainReminders?.(bard) ?? [];
    if (!reminders.length) return;
    const name = await askOwner(bard, { kind: "bardEffortless", names: reminders.map((r) => r.name) }, 120_000).catch(() => null);
    if (!name) return;
    await genApi()?.turns?.markSustained?.(combatant, name);
    Hooks.callAll("pncaSustained", { actor: bard, name });
    await postNote(`<p>${esc(t("Effortless.Done", { name: bard.name, spell: name }))}</p>`, { actor: bard });
}
onAsk("bardEffortless", async ({ names }) => wait({
    window: { title: t("Effortless.Title"), icon: "fa-solid fa-hourglass-half" },
    classes: ["pnca-prompt"],
    content: `<p>${esc(t("Effortless.Intro"))}</p>`,
    buttons: [...names.map((n, i) => ({ action: `n${i}`, label: n, default: i === 0, callback: () => n })), { action: "no", label: t("Follow.Not"), callback: () => null }],
}));

/* -------------------------------------------- */
/*  Daily choices                               */
/* -------------------------------------------- */

const repertoireOf = (bard) => {
    const entries = bard.spellcasting?.contents ?? [...(bard.spellcasting ?? [])];
    const entry = entries.find((e) => e.isSpontaneous || e.system?.prepared?.value === "spontaneous");
    if (!entry) return { entry: null, spells: [] };
    const spells = (bard.itemTypes?.spell ?? []).filter((s) => s.system?.location?.value === entry.id && !(s.system?.traits?.value ?? []).includes("cantrip") && !(s.system?.traits?.value ?? []).includes("focus"));
    return { entry, spells };
};
const rankOf = (s) => Number(s.system?.level?.value ?? s.level ?? 1);

/** After Rest for the Night (the bard's client) */
export async function onRest(actor) {
    if (!isBard(actor) || !actor.isOwner) return;
    if (on("bardDaily") && hasFeat(actor, "esoteric-polymath")) await askOwner(actor, { kind: "bardPolymath", actor: actor.uuid }, 600_000).catch(() => null);
    if (on("bardDaily") && hasFeat(actor, "versatile-signature")) await askOwner(actor, { kind: "bardSignature", actor: actor.uuid }, 600_000).catch(() => null);
}

/** Versatile Signature: swap one signature spell for another of the same rank */
export async function versatileSignature(bard) {
    const { spells } = repertoireOf(bard);
    const signatures = spells.filter((s) => s.system?.location?.signature);
    const options = [];
    for (const sig of signatures) {
        for (const other of spells.filter((s) => s !== sig && rankOf(s) === rankOf(sig) && !s.system?.location?.signature)) {
            options.push({ value: `${sig.id}|${other.id}`, label: t("Signature.Swap", { rank: rankOf(sig), from: sig.name, to: other.name }) });
        }
    }
    if (!options.length) return null;
    const pick = await wait({
        window: { title: t("Signature.Title"), icon: "fa-solid fa-star" },
        content: `<p>${esc(t("Signature.Intro"))}</p><div class="form-group"><select name="swap"><option value="">${esc(t("Signature.Keep"))}</option>${options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select></div>`,
        buttons: [{ action: "go", label: t("Signature.Save"), default: true, callback: (_e, button) => button.form.querySelector('[name="swap"]').value }],
    });
    if (!pick) return null;
    const [fromId, toId] = pick.split("|");
    await bard.items.get(fromId)?.update({ "system.location.signature": false });
    await bard.items.get(toId)?.update({ "system.location.signature": true });
    return { from: fromId, to: toId };
}
onAsk("bardSignature", async ({ actor }) => {
    const doc = fromUuidSync(actor);
    return doc ? !!(await versatileSignature(doc)) : false;
});

/** Esoteric Polymath: the book of occult spells, and the one spell for today */
export async function polymath(bard) {
    const state = bard.getFlag(MOD, "bard") ?? {};
    const { entry, spells } = repertoireOf(bard);
    // Yesterday's choice ends (Eclectic Polymath can keep a spell that was added)
    const yesterday = state.polymath ?? null;
    if (yesterday?.added) {
        const added = bard.items.get(yesterday.added);
        let keep = false;
        if (added && hasFeat(bard, "eclectic-polymath")) {
            const sameRank = spells.filter((s) => s.id !== added.id && rankOf(s) === rankOf(added));
            if (sameRank.length) {
                const drop = await wait({
                    window: { title: t("Polymath.Title"), icon: "fa-solid fa-book" },
                    content: `<p>${esc(t("Polymath.Keep", { name: added.name }))}</p><div class="form-group"><select name="drop"><option value="">${esc(t("Polymath.LetGo", { name: added.name }))}</option>${sameRank.map((s) => `<option value="${esc(s.id)}">${esc(t("Polymath.Drop", { name: s.name }))}</option>`).join("")}</select></div>`,
                    buttons: [{ action: "go", label: t("Polymath.Ok"), default: true, callback: (_e, button) => button.form.querySelector('[name="drop"]').value }],
                });
                if (drop) {
                    await bard.items.get(drop)?.delete();
                    await added.update({ [`flags.${MOD}.-=polymath`]: null }).catch(() => {});
                    keep = true;
                }
            }
        }
        if (added && !keep) await added.delete().catch(() => {});
    } else if (yesterday?.signature) {
        await bard.items.get(yesterday.signature)?.update({ "system.location.signature": false }).catch(() => {});
    }
    const book = [...new Set(state.book ?? [])];
    const fresh = repertoireOf(bard);
    const inRepertoire = fresh.spells.map((s) => ({ key: `r:${s.id}`, name: s.name, rank: rankOf(s) }));
    const fromBook = [];
    for (const uuid of book) {
        const idx = fromUuidSync(uuid);
        if (!idx || fresh.spells.some((s) => s.sourceId === uuid || s._stats?.compendiumSource === uuid)) continue;
        fromBook.push({ key: `b:${uuid}`, name: idx.name, rank: Number(idx.system?.level?.value ?? 1) });
    }
    const list = [...inRepertoire, ...fromBook].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    const pick = await wait({
        window: { title: t("Polymath.Title"), icon: "fa-solid fa-book" },
        render: (_event, dialog) => {
            const zone = dialog.element?.querySelector?.(".pnca-drop");
            zone?.addEventListener("dragover", (e) => e.preventDefault());
            zone?.addEventListener("drop", async (e) => {
                e.preventDefault();
                let data = null;
                try {
                    data = JSON.parse(e.dataTransfer.getData("text/plain"));
                } catch {
                    return;
                }
                const doc = data?.uuid ? await fromUuid(data.uuid).catch(() => null) : null;
                if (doc?.type !== "spell") return;
                const cur = bard.getFlag(MOD, "bard") ?? {};
                await bard.setFlag(MOD, "bard", { ...cur, book: [...new Set([...(cur.book ?? []), doc.uuid])] });
                const select = dialog.element.querySelector('[name="spell"]');
                const opt = document.createElement("option");
                opt.value = `b:${doc.uuid}`;
                opt.textContent = `${t("Polymath.Rank", { n: Number(doc.system?.level?.value ?? 1) })} ${doc.name}`;
                select?.append(opt);
                if (select) select.value = opt.value;
                zone.textContent = t("Polymath.Added", { name: doc.name });
            });
        },
        content: `<p>${esc(t("Polymath.Intro"))}</p>
<div class="form-group"><select name="spell"><option value="">${esc(t("Polymath.None"))}</option>${list.map((s) => `<option value="${esc(s.key)}">${esc(t("Polymath.Rank", { n: s.rank }))} ${esc(s.name)}</option>`).join("")}</select></div>
<div class="pnca-drop nga-muted">${esc(t("Polymath.DropHere"))}</div>`,
        buttons: [{ action: "go", label: t("Polymath.Ok"), default: true, callback: (_e, button) => button.form.querySelector('[name="spell"]').value }],
    });
    const next = { ...(bard.getFlag(MOD, "bard") ?? {}), polymath: null };
    if (pick?.startsWith("r:")) {
        const spell = bard.items.get(pick.slice(2));
        if (spell && !spell.system?.location?.signature) {
            await spell.update({ "system.location.signature": true });
            next.polymath = { signature: spell.id };
        }
    } else if (pick?.startsWith("b:") && entry) {
        const doc = await fromUuid(pick.slice(2)).catch(() => null);
        if (doc) {
            const data = doc.toObject();
            data.system.location = { ...(data.system.location ?? {}), value: entry.id };
            foundry.utils.setProperty(data, `flags.${MOD}.polymath`, true);
            const [made] = await bard.createEmbeddedDocuments("Item", [data]);
            if (made) next.polymath = { added: made.id };
        }
    }
    await bard.setFlag(MOD, "bard", next);
    return next.polymath;
}
onAsk("bardPolymath", async ({ actor }) => {
    const doc = fromUuidSync(actor);
    return doc ? (await polymath(doc)) ?? false : false;
});

/** Masquerade of Seasons Stance: the trait to resist */
export const MASQUERADE_TRAITS = ["water", "fire", "void", "cold"];
async function masquerade(bard, item) {
    const trait = await wait({
        window: { title: item.name, icon: "fa-solid fa-masks-theater" },
        classes: ["pnca-prompt"],
        content: `<p>${esc(t("Masquerade.Intro"))}</p>`,
        buttons: MASQUERADE_TRAITS.map((tr, i) => ({ action: tr, label: t(`Masquerade.${tr}`), default: i === 0, callback: () => tr })),
    });
    if (!trait) return null;
    return asGM({ action: "bardMasquerade", bard: bard.uuid, trait, item: item.uuid });
}
export function masqueradeRule(level, trait) {
    const value = level >= 12 ? Math.floor(level / 2) : 5;
    return ["fire", "cold", "void"].includes(trait)
        ? { key: "Resistance", type: trait, value }
        : { key: "Resistance", type: "all-damage", value, predicate: [{ or: ["item:trait:water", "origin:item:trait:water", "water"] }], label: t("Masquerade.water") };
}
onGM("bardMasquerade", async ({ bard, trait, item }) => {
    const actor = fromUuidSync(bard);
    const feat = fromUuidSync(item);
    if (!actor) return null;
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.masquerade).map((e) => e.id);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old).catch(() => {});
    const [made] = await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Masquerade.Effect", { trait: t(`Masquerade.${trait}`) }),
        img: feat?.img ?? "icons/svg/aura.svg",
        system: { slug: "stance-masquerade-of-seasons", description: { value: `<p>${esc(t("Masquerade.Text", { trait: t(`Masquerade.${trait}`) }))}</p>` }, traits: { value: ["stance"] }, duration: { value: -1, unit: "encounter", expiry: null, sustained: false }, tokenIcon: { show: true }, rules: [masqueradeRule(actor.level ?? 1, trait)], context: effectContext(actor, docOf(tokenOf(actor)), feat, actor, docOf(tokenOf(actor))) },
        flags: { [MOD]: { masquerade: trait } },
    }]).catch((err) => warn("Masquerade", err)) ?? [];
    return made?.id ?? null;
});

/* -------------------------------------------- */
/*  Other feats                                 */
/* -------------------------------------------- */

const immuneKey = (feat, bard) => `immune-${feat}-${bard.id}`;
const isImmune = (actor, feat, bard) => (actor?.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.immune === immuneKey(feat, bard));
async function makeImmune(tokens, feat, bard, name, duration) {
    await asGM({ action: "bardImmune", tokens: tokens.map((tk) => tk.uuid), key: immuneKey(feat, bard), name, duration });
}
onGM("bardImmune", async ({ tokens, key, name, duration }) => {
    for (const uuid of tokens) {
        const tok = fromUuidSync(uuid);
        if (!tok?.actor) continue;
        await tok.actor.createEmbeddedDocuments("Item", [{ type: "effect", name, img: "icons/svg/padlock.svg", system: { duration, tokenIcon: { show: false }, rules: [] }, flags: { [MOD]: { immune: key } } }]).catch(() => {});
    }
    return true;
});

/** Bestial Snarling: one Nature or Performance check against each adjacent enemy's Will DC */
async function bestialSnarling(bard, item) {
    const mine = docOf(tokenOf(bard));
    if (!mine) return;
    const minions = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && tk.actor !== bard && tk.actor.traits?.has?.("minion") && !isEnemyOf(bard, tk.actor));
    const sources = [mine, ...minions];
    const targets = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && isEnemyOf(bard, tk.actor) && !tk.actor.isDead && sources.some((s) => distanceBetween(s, tk) <= 5) && !isImmune(tk.actor, "bestial-snarling", bard));
    if (!targets.length) {
        await postNote(`<p>${esc(t("Snarl.NoOne"))}</p>`, { actor: bard });
        return;
    }
    const nature = bard.skills?.nature;
    const perf = bard.skills?.performance;
    const skill = await wait({
        window: { title: item.name, icon: "fa-solid fa-paw" },
        classes: ["pnca-prompt"],
        content: `<p>${esc(t("Snarl.Intro", { n: targets.length }))}</p>`,
        buttons: [perf, nature].filter(Boolean).map((s, i) => ({ action: s.slug, label: `${s.label} (${s.mod >= 0 ? "+" : ""}${s.mod})`, default: i === 0, callback: () => s })),
    });
    if (!skill) return;
    const roll = await skill.roll({ extraRollOptions: ["action:bestial-snarling", "auditory", "emotion", "fear", "mental"], skipDialog: true }).catch(() => null);
    if (!roll) return;
    const results = targets.map((tk) => {
        const dc = tk.actor.saves?.will?.dc?.value ?? tk.actor.system?.saves?.will?.dc ?? 10 + (tk.actor.system?.saves?.will?.value ?? 0);
        const degree = degreeOf(roll.total, dc, dieOf(roll));
        const animal = !!tk.actor.traits?.has?.("animal");
        return { token: tk.uuid, degree, value: degree >= 2 ? (animal ? 2 : 1) : 0 };
    });
    await asGM({ action: "bardFrighten", bard: bard.uuid, item: item.uuid, results });
    await makeImmune(targets, "bestial-snarling", bard, t("Snarl.Immune", { name: bard.name }), { value: 10, unit: "minutes", expiry: null, sustained: false });
}
onGM("bardFrighten", async ({ bard, item, results }) => {
    const origin = fromUuidSync(bard);
    const feat = fromUuidSync(item);
    const lines = [];
    for (const r of results) {
        const tok = fromUuidSync(r.token);
        if (!tok?.actor) continue;
        if (r.value) {
            await addCondition({ actor: tok.actor, token: tok, item: feat, sourceName: feat?.name ?? "", degree: DEGREES[r.degree], origin, originToken: docOf(tokenOf(origin)), slug: "frightened", uuid: conditionUuid("frightened"), name: game.pf2e?.ConditionManager?.getCondition?.("frightened")?.name ?? "Frightened", value: r.value, duration: null }).catch(() => null);
            lines.push(t("Snarl.Frightened", { name: tok.name, n: r.value }));
        } else lines.push(t("Snarl.Unmoved", { name: tok.name }));
    }
    await postNote(`<div class="nga-note-title">${esc(feat?.name ?? "")}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, { actor: origin });
    return true;
});

/** Combat Reading: the GM rolls the secret Occultism check and sees what could be told */
async function combatReading(bard, item) {
    const hiddenSlugs = ["concealed", "hidden", "undetected"];
    const enemies = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && !tk.hidden && isEnemyOf(bard, tk.actor) && !hiddenSlugs.some((s) => tk.actor.hasCondition?.(s)) && !isImmune(tk.actor, "combat-reading", bard));
    if (!enemies.length) return;
    const pick = await wait({
        window: { title: item.name, icon: "fa-solid fa-eye" },
        classes: ["pnca-prompt"],
        content: `<p>${esc(t("Reading.Pick"))}</p>`,
        buttons: enemies.slice(0, 8).map((tk, i) => ({ action: tk.id, label: visibleName(tk), default: i === 0, callback: () => tk.uuid })),
    });
    if (!pick) return;
    await asGM({ action: "bardReading", bard: bard.uuid, target: pick, item: item.uuid });
    await makeImmune([fromUuidSync(pick)].filter(Boolean), "combat-reading", bard, t("Reading.Immune", { name: bard.name }), { value: 1, unit: "days", expiry: null, sustained: false });
}

/** What Combat Reading can reveal, worked out for the GM */
export function readingFacts(actor) {
    const facts = [];
    const weak = [...(actor.system?.attributes?.weaknesses ?? actor.attributes?.weaknesses ?? [])].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0];
    if (weak) facts.push(t("Reading.Weakness", { type: weak.label ?? weak.type, n: weak.value }));
    const saves = ["fortitude", "reflex", "will"].map((s) => ({ s, mod: actor.saves?.[s]?.mod ?? actor.system?.saves?.[s]?.value ?? 0 })).sort((a, b) => a.mod - b.mod);
    if (saves.length) facts.push(t("Reading.LowSave", { save: game.i18n.localize(CONFIG.PF2E?.saves?.[saves[0].s] ?? saves[0].s), n: saves[0].mod }));
    const imm = [...(actor.system?.attributes?.immunities ?? actor.attributes?.immunities ?? [])][0];
    if (imm) facts.push(t("Reading.Immunity", { type: imm.label ?? imm.type }));
    const res = [...(actor.system?.attributes?.resistances ?? actor.attributes?.resistances ?? [])].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0];
    if (res) facts.push(t("Reading.Resistance", { type: res.label ?? res.type, n: res.value }));
    return facts;
}
onGM("bardReading", async ({ bard, target, item }) => {
    const actor = fromUuidSync(bard);
    const tok = fromUuidSync(target);
    const feat = fromUuidSync(item);
    if (!actor || !tok?.actor) return null;
    const dc = Math.max(tok.actor.skills?.deception?.dc?.value ?? 0, tok.actor.skills?.stealth?.dc?.value ?? 0) || 10 + (tok.actor.level ?? 0);
    const stat = actor.skills?.occultism;
    let degree = null;
    let total = null;
    if (stat) {
        const roll = await stat.roll({ dc: { value: dc }, rollMode: "blindroll", extraRollOptions: ["action:combat-reading", "secret"], skipDialog: true }).catch(() => null);
        degree = typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : null;
        total = roll?.total ?? null;
    }
    const facts = readingFacts(tok.actor);
    const tell = degree === 3 ? t("Reading.TellTwo") : degree === 2 ? t("Reading.TellOne") : degree === 0 ? t("Reading.TellFalse") : t("Reading.TellNothing");
    await postNote(`<div class="nga-note-title">${esc(t("Reading.GMTitle", { bard: actor.name, name: tok.name }))}</div><ul class="nga-lines"><li>${esc(t("Reading.Result", { total: total ?? "?", dc, degree: degree === null ? "?" : game.i18n.localize(`PF2E.Check.Result.Degree.Check.${DEGREES[degree]}`) }))}</li><li>${esc(tell)}</li>${facts.map((f) => `<li>${esc(f)}</li>`).join("") || `<li>${esc(t("Reading.NoFacts"))}</li>`}</ul>`, { actor, gmOnly: true });
    void feat;
    return degree;
});

/** Infectious Joke: a Will save against the bard's Performance DC on a card */
async function infectiousJoke(bard, item, { sustain = false } = {}) {
    const target = [...(game.user.targets ?? [])].map((tk) => tk.document).find((d) => d?.actor && d.actor !== bard) ?? null;
    if (!target) {
        ui.notifications?.warn(t("Joke.Target"));
        return;
    }
    const dc = bard.skills?.performance?.dc?.value ?? null;
    if (!Number.isFinite(dc)) return;
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: bard }),
        content: `<div class="pnca-note"><div class="nga-note-title">${esc(item.name)}</div><p>${esc(t(sustain ? "Joke.Sustained" : "Joke.Card"))}</p></div>`,
        flags: {
            [GEN]: { saveRequests: [{ statistic: "will", basic: false, dc, itemUuid: item.uuid }], targets: [target.uuid] },
            [MOD]: { joke: { bard: bard.uuid, item: item.uuid, target: target.uuid, started: bard.getFlag(MOD, "bard")?.jokeStarted ?? Date.now() } },
        },
    });
    if (!sustain) await bard.setFlag(MOD, "bard", { ...(bard.getFlag(MOD, "bard") ?? {}), jokeStarted: Date.now() });
}

/** GM: the joke's save is in */
async function jokeSaved(message) {
    const data = message.flags?.[MOD]?.joke;
    if (!data || data.done) return;
    const tok = fromUuidSync(data.target);
    const save = tok ? genApi()?.engine?.saveFor?.(message, tok) : null;
    const outcome = save?.outcome ?? save?.success;
    if (!outcome) return;
    await message.update({ [`flags.${MOD}.joke.done`]: true });
    const bard = fromUuidSync(data.bard);
    const item = fromUuidSync(data.item);
    if (outcome === "criticalSuccess") {
        // The joke ends for everyone
        for (const t2 of canvas?.scene?.tokens ?? []) {
            const ids = (t2.actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.joke === bard?.uuid).map((e) => e.id);
            if (ids.length) await t2.actor.deleteEmbeddedDocuments("Item", ids).catch(() => {});
        }
        await postNote(`<p>${esc(t("Joke.Ends", { name: tok.name }))}</p>`, { actor: bard });
        return;
    }
    await jokeEffect(tok, bard, item);
    const lines = [t("Joke.Laughing", { name: tok.name })];
    if (["failure", "criticalFailure"].includes(outcome)) {
        await addCondition({ actor: tok.actor, token: tok, item, sourceName: item?.name ?? "", degree: outcome, origin: bard, originToken: docOf(tokenOf(bard)), slug: "slowed", uuid: conditionUuid("slowed"), name: game.pf2e?.ConditionManager?.getCondition?.("slowed")?.name ?? "Slowed", value: 1, duration: { value: 1, unit: "rounds", expiry: "turn-end", sustained: false } }).catch(() => null);
        lines.push(t("Joke.Slowed", { name: tok.name }));
    }
    if (outcome === "criticalFailure") {
        await tok.actor.toggleCondition?.("prone", { active: true }).catch?.(() => {});
        lines.push(t("Joke.Prone", { name: tok.name }));
    }
    await postNote(`<div class="nga-note-title">${esc(item?.name ?? "")}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, { actor: bard });
}

async function jokeEffect(tok, bard, item) {
    const old = (tok.actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.joke === bard?.uuid).map((e) => e.id);
    if (old.length) await tok.actor.deleteEmbeddedDocuments("Item", old).catch(() => {});
    await tok.actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Joke.Effect"),
        img: item?.img ?? "icons/svg/sun.svg",
        system: { description: { value: `<p>${esc(t("Joke.EffectText"))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-end", sustained: true }, tokenIcon: { show: true }, rules: [], context: effectContext(bard, docOf(tokenOf(bard)), item, tok.actor, tok) },
        flags: { [MOD]: { joke: bard?.uuid, noReactions: true } },
    }]).catch((err) => warn("Infectious Joke", err));
}

/** The joke's card: a "Sustain: another save" button for the bard */
function renderJoke(message, html) {
    const data = message.flags?.[MOD]?.joke;
    if (!data) return;
    const bard = fromUuidSync(data.bard);
    if (!bard?.isOwner) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const box = root?.querySelector?.(".pnca-note");
    if (!box || box.querySelector(".pnca-joke-foot")) return;
    if (Date.now() - (data.started ?? 0) > 60_000 * 10) return;
    const foot = document.createElement("div");
    foot.className = "pnca-joke-foot";
    foot.innerHTML = `<button type="button" class="nga-save-button">${esc(t("Joke.Sustain"))}</button>`;
    foot.querySelector("button").addEventListener("click", async (event) => {
        event.preventDefault();
        const item = fromUuidSync(data.item);
        await asGM({ action: "bardJokeRefresh", bard: bard.uuid });
        if (item) await infectiousJoke(bard, item, { sustain: true });
    });
    box.append(foot);
}
onGM("bardJokeRefresh", async ({ bard }) => {
    const combat = game.combat;
    for (const tk of canvas?.scene?.tokens ?? []) {
        for (const e of tk.actor?.itemTypes?.effect ?? []) {
            if (e.flags?.[MOD]?.joke !== bard) continue;
            await e.update({ "system.start.value": game.time?.worldTime ?? 0, "system.start.initiative": combat?.combatant?.initiative ?? null }).catch(() => {});
        }
    }
    return true;
});

/** Misdirecting Composition: after a successful Feint, the target is off-guard to an ally's melee attacks instead */
async function misdirectFeint(message) {
    const bard = message.actor;
    const ctx = ctxOf(message);
    if (!isBard(bard) || !(ctx?.options ?? []).includes("action:feint") || !["success", "criticalSuccess"].includes(ctx.outcome)) return;
    const pending = bard.getFlag(MOD, "bard")?.misdirect;
    if (!pending || Date.now() - pending > 90_000) return;
    await bard.setFlag(MOD, "bard", { ...(bard.getFlag(MOD, "bard") ?? {}), misdirect: null });
    const target = ctx.target?.token ? fromUuidSync(ctx.target.token) : null;
    if (!target?.actor) return;
    const allies = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && tk.actor !== bard && !isEnemyOf(bard, tk.actor) && distanceBetween(tk, target) <= 5);
    const pick = await pickAlly(bard, allies, { title: t("Misdirect.Title"), intro: t("Misdirect.Pick", { name: visibleName(target) }) });
    const ally = pick ? fromUuidSync(pick) : null;
    if (!ally?.actor) return;
    await asGM({ action: "bardMisdirect", ally: ally.uuid, target: target.uuid, bard: bard.uuid });
    await postNote(`<p>${esc(t("Misdirect.Done", { name: visibleName(target), ally: ally.name }))}</p>`, { actor: bard });
}
onGM("bardMisdirect", async ({ ally, target, bard }) => {
    const tok = fromUuidSync(ally);
    const origin = fromUuidSync(bard);
    if (!tok?.actor) return false;
    await tok.actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Misdirect.Effect"),
        img: "icons/svg/daze.svg",
        system: {
            description: { value: `<p>${esc(t("Misdirect.EffectText"))}</p>` },
            duration: { value: 1, unit: "rounds", expiry: "turn-end", sustained: false },
            tokenIcon: { show: true },
            rules: [{ key: "TokenMark", slug: "pnca-misdirect", uuid: target }, { key: "EphemeralEffect", affects: "target", selectors: ["strike-attack-roll"], predicate: ["target:mark:pnca-misdirect", "item:melee"], uuid: OFF_GUARD }],
            context: effectContext(origin, docOf(tokenOf(origin)), null, tok.actor, tok),
        },
        flags: { [MOD]: { misdirect: target } },
    }]).catch((err) => warn("Misdirecting Composition", err));
    return true;
});
async function misdirectUsed(message) {
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll") return;
    const effect = (message.actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.misdirect && e.flags[MOD].misdirect === ctx.target?.token);
    if (effect && (ctx.options ?? []).includes("item:melee")) await effect.delete().catch(() => {});
}

/** Helt's Spelldance: Performance against every observer's Perception DC */
async function heltsSpelldance(bard, item) {
    const mine = docOf(tokenOf(bard));
    const observers = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && tk.actor !== bard && isEnemyOf(bard, tk.actor) && !tk.actor.isDead && !tk.actor.hasCondition?.("blinded") && !isImmune(tk.actor, "helts-spelldance", bard));
    if (!observers.length || !mine) return;
    const roll = await bard.skills?.performance?.roll?.({ extraRollOptions: ["action:helts-spelldance"], skipDialog: true }).catch(() => null);
    if (!roll) return;
    const beaten = [];
    const crits = [];
    for (const tk of observers) {
        const dc = tk.actor.perception?.dc?.value ?? tk.actor.system?.perception?.dc ?? 10 + (tk.actor.system?.perception?.value ?? tk.actor.system?.attributes?.perception?.value ?? 0);
        const d = degreeOf(roll.total, dc, dieOf(roll));
        if (d >= 2) beaten.push(tk.uuid);
        if (d === 3) crits.push(tk.uuid);
    }
    await asGM({ action: "bardSpelldance", bard: bard.uuid, item: item.uuid, beaten, crits });
    await makeImmune(observers, "helts-spelldance", bard, t("Spelldance.Immune", { name: bard.name }), { value: 10, unit: "minutes", expiry: null, sustained: false });
    await postNote(`<div class="nga-note-title">${esc(item.name)}</div><ul class="nga-lines"><li>${esc(t("Spelldance.Beaten", { n: beaten.length, of: observers.length }))}</li>${crits.length ? `<li>${esc(t("Spelldance.Crits", { n: crits.length }))}</li>` : ""}<li>${esc(t("Spelldance.Then"))}</li></ul>`, { actor: bard });
}
onGM("bardSpelldance", async ({ bard, item, beaten, crits }) => {
    const actor = fromUuidSync(bard);
    const feat = fromUuidSync(item);
    if (!actor) return false;
    await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Spelldance.Effect"),
        img: feat?.img ?? "icons/svg/wing.svg",
        system: { description: { value: `<p>${esc(t("Spelldance.EffectText"))}</p>` }, duration: { value: 0, unit: "rounds", expiry: "turn-end", sustained: false }, tokenIcon: { show: true }, rules: [] },
        flags: { [MOD]: { spelldance: { beaten } } },
    }]).catch(() => {});
    for (const uuid of crits) {
        const tok = fromUuidSync(uuid);
        if (tok?.actor) await addEffectFromUuid(tok.actor, EFFECTS.helt, { origin: actor, originToken: docOf(tokenOf(actor)), token: tok, item: feat }).catch(() => {});
    }
    return true;
});

/** True Hypercognition: up to five Recall Knowledge checks, each with every skill that applies */
async function trueHypercognition(bard) {
    const sign = (n) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
    const skillsFor = (uuid) => recallSkillsFor(bard, uuid ? fromUuidSync(uuid)?.actor : null).list.map((x) => `${x.label} (${sign(x.mod)})${x.lessApplicable ? ` ${t("Hyper.Harder")}` : ""}`).join(", ");
    for (let i = 0; i < 5; i++) {
        const enemies = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && !tk.hidden && tk.actor !== bard);
        const answer = await wait({
            window: { title: t("Hyper.Title", { n: i + 1 }), icon: "fa-solid fa-brain" },
            content: `<p>${esc(t("Hyper.Intro", { n: i + 1 }))}</p>
<div class="form-group"><label>${esc(t("Hyper.Creature"))}</label><select name="creature"><option value="">${esc(t("Hyper.Anything"))}</option>${enemies.map((tk) => `<option value="${esc(tk.uuid)}">${esc(visibleName(tk))}${recallCountOf(tk.actor, bard) ? ` (${esc(t("Hyper.Count", { n: recallCountOf(tk.actor, bard) }))})` : ""}</option>`).join("")}</select></div>
<div class="pnca-note"><p><strong>${esc(t("Hyper.Rolls"))}</strong> <span class="pnca-recall-skills">${esc(skillsFor(""))}</span></p></div>`,
            render: (_event, dialog) => {
                const root = dialog.element ?? dialog;
                const creature = root.querySelector?.('[name="creature"]');
                const skills = root.querySelector?.(".pnca-recall-skills");
                creature?.addEventListener("change", () => {
                    if (skills) skills.textContent = skillsFor(creature.value);
                });
            },
            buttons: [
                { action: "go", label: t("Hyper.Roll"), default: true, callback: (_e, button) => ({ creature: button.form.querySelector('[name="creature"]').value }) },
                { action: "stop", label: t("Hyper.Done"), callback: () => null },
            ],
        });
        if (!answer) return i;
        const target = answer.creature ? fromUuidSync(answer.creature) : null;
        await recallAll(bard, target).catch((err) => warn("Recall Knowledge", err));
    }
    return 5;
}

/* -------------------------------------------- */
/*  Wiring                                      */
/* -------------------------------------------- */

const CARD_FEATS = {
    "bestial-snarling": { setting: "bardFeats", fn: bestialSnarling },
    "combat-reading": { setting: "bardFeats", fn: combatReading },
    "infectious-joke": { setting: "bardFeats", fn: (a, i) => infectiousJoke(a, i) },
    "helts-spelldance": { setting: "bardFeats", fn: heltsSpelldance },
    "true-hypercognition": { setting: "bardFeats", fn: (a) => trueHypercognition(a) },
    "masquerade-of-seasons-stance": { setting: "bardMasquerade", fn: masquerade },
};

/** The author's client */
export async function onCreateMine(message) {
    const actor = message.actor;
    if (!isBard(actor)) return;
    if (isSpellCastMessage(message)) {
        if (message.flags?.[MOD]?.areaPending) await askArea(message).catch((err) => warn("Bard area", err));
        await onCast(message).catch((err) => warn("Bard cast", err));
        return;
    }
    const ctx = ctxOf(message);
    if (ctx?.type === "attack-roll" && on("bardTriumphant")) await triumphant(message).catch((err) => warn("Triumphant Inspiration", err));
    if (ctx && on("bardFeats")) await misdirectFeint(message).catch((err) => warn("Misdirecting Composition", err));
    const item = message.item;
    if (!item || ctx) return;
    const slug = slugOf(item);
    if (SPELLSHAPES.includes(slug)) await rememberSpellshape(actor, slug);
    if (slug === "misdirecting-composition" && on("bardFeats")) await actor.setFlag(MOD, "bard", { ...(actor.getFlag(MOD, "bard") ?? {}), misdirect: Date.now() });
    const handler = CARD_FEATS[slug];
    if (handler && on(handler.setting)) await handler.fn(actor, item).catch((err) => warn(item.name, err));
}

/** The GM */
export async function onCreateGM(message) {
    const ctx = ctxOf(message);
    if (ctx?.type === "attack-roll") await misdirectUsed(message).catch(() => {});
    // Inspirational Focus: Refocus refills the whole pool
    const item = message.item;
    if (!ctx && item && ["refocus"].includes(slugOf(item)) && on("bardInspirationalFocus") && hasFeat(message.actor, "inspirational-focus")) {
        const focus = message.actor.system?.resources?.focus;
        if (focus && focus.value < focus.max) {
            await message.actor.update({ "system.resources.focus.value": focus.max });
            await postNote(`<p>${esc(t("Focus.Full", { name: message.actor.name, n: focus.max }))}</p>`, { actor: message.actor });
        }
    }
}

export async function onUpdateGM(message) {
    if (message.flags?.[MOD]?.joke) await jokeSaved(message).catch((err) => warn("Infectious Joke", err));
}

export function renderCard(message, html) {
    onRender(message, html);
    renderJoke(message, html);
}

export const _test = { spellshapesOf, affectedBy, coneFor, masqueradeRule, readingFacts, extendComposition, versatileSignature, polymath, isBard, degreeOf, oneActionCompositionCantrips, followUp, onCast, askArea, jokeSaved, bestialSnarling, heltsSpelldance, combatReading, misdirectFeint, roundKey, trueHypercognition };
