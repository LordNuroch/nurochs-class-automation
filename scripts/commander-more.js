/**
 * Commander: the rest of the class's table work
 *
 * - Prepared tactics: picked after the squad at daily preparations (or the "Tactics" button on the sheet), with
 *   Insta-Ballista's chosen squadmates. Using a tactic that isn't prepared asks first.
 * - Adaptive Stratagem and Rapid Assessment when the commander rolls initiative.
 * - Insta-Ballista: the commander's Strike with the impromptu ballista (martial proficiency, +1 item bonus per
 *   assisting squadmate, up to +4) and its 10d12 piercing damage.
 * - Seek and Destroy: after a successful Seek, the GM ticks who was found; the squadmate's next Strike against one of
 *   them gets precision damage equal to half the commander's level.
 * - Protective Screen: the squadmate the Stride ends next to gets the screen (Reaction Automation skips reactions to
 *   their spells and ranged attacks); it ends at the end of their next turn, or when they're no longer adjacent.
 * - For Talmandor! For Freedom!: the commander picks one effect on each creature, the GM checks the DC and rank, the
 *   commander rolls Warfare Lore to counteract, and the counteracted ones end.
 * - Passage of Lines: "Swap with …" buttons; the tokens swap places.
 * - Bloody Guillotine: enemies who can see a creature it kills save against being sickened.
 */

import { MOD, warn, esc, isActiveGM, ctxOf, tokenOf, distanceBetween, roundKey, isEnemyOf, onAsk, onGM, askOwner, asGM, applyRoll, damageRollClass, postNote, recallSkillsFor, recallAll, recallCountOf } from "./core.js";
import { internals as C, startSaves, isTactic, isCommander, squadOf } from "./commander.js";

const t = (key, data) => (data ? game.i18n.format(`${MOD}.Commander.${key}`, data) : game.i18n.localize(`${MOD}.Commander.${key}`));
const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return true;
    }
};
export const on = (key) => setting("enabled") !== false && setting(key) !== false;
const DialogV2 = () => foundry.applications?.api?.DialogV2 ?? null;
const HIT = ["success", "criticalSuccess"];

/** The standard DC for a level (Core Rulebook table) */
export function levelDC(level) {
    const table = [14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];
    const l = Math.max(-1, Math.min(25, Math.floor(Number(level) || 0)));
    return l < 0 ? 13 : table[l];
}
const rankOfLevel = (level) => Math.max(0, Math.ceil((Number(level) || 0) / 2));

/* -------------------------------------------- */
/*  Prepared tactics                            */
/* -------------------------------------------- */

/** Every tactic the commander knows (their folio) */
export function folioOf(commander) {
    const seen = new Set();
    return (commander?.items?.contents ?? [...(commander?.items ?? [])]).filter((i) => {
        if (!isTactic(i)) return false;
        const slug = C.slugOf(i);
        if (seen.has(slug)) return false;
        seen.add(slug);
        return true;
    });
}

/** How many tactics can be prepared: 3, then 4, 5 and 6 with Expert, Master and Legendary Tactician */
export function preparedMax(commander) {
    let n = 3;
    for (const slug of ["expert-tactician", "master-tactician", "legendary-tactician"]) {
        if ((commander?.items ?? []).some((i) => C.slugOf(i) === slug)) n += 1;
    }
    return n;
}

const categoryOf = (item) => {
    const tags = item?.system?.traits?.otherTags ?? [];
    const tag = tags.find((x) => /^commander-[a-z]+-tactic$/.test(x));
    return tag ? tag.replace(/^commander-|-tactic$/g, "") : "offensive";
};

export function preparedOf(commander) {
    const state = C.stateOf(commander);
    return Array.isArray(state.prepared) ? state.prepared : null;
}

/** The prepared-tactics picker, on the commander's owner's screen */
export async function pickTactics(commander) {
    if (!commander?.isOwner || !on("cmdPrepared")) return null;
    const folio = folioOf(commander);
    if (!folio.length) return null;
    const state = C.stateOf(commander);
    const max = preparedMax(commander);
    const prepared = new Set(state.prepared ?? []);
    const ballistaKnown = folio.some((i) => C.slugOf(i) === "insta-ballista");
    const squad = squadOf(commander);
    const carriers = new Set(state.ballista ?? []);
    const rows = folio.map((i) => `<label class="pnca-check"><input type="checkbox" name="tactic" value="${esc(C.slugOf(i))}"${prepared.has(C.slugOf(i)) ? " checked" : ""}> <img src="${esc(i.img)}" alt=""> <span>${esc(i.name)} <span class="nga-muted">${esc(t(`Prepared.Cat.${categoryOf(i)}`))}</span></span></label>`).join("");
    const ballista = ballistaKnown && squad.length
        ? `<p class="pnca-sub"><strong>${esc(t("Prepared.Ballista"))}</strong> <span class="nga-muted">${esc(t("Prepared.BallistaHint"))}</span></p><div class="pnca-checks">${squad.map((a) => `<label class="pnca-check"><input type="checkbox" name="carrier" value="${esc(a.uuid)}"${carriers.has(a.uuid) ? " checked" : ""}> <img src="${esc(a.prototypeToken?.texture?.src ?? a.img)}" alt=""> <span>${esc(a.name)}</span></label>`).join("")}</div>`
        : "";
    const result = await DialogV2()?.wait({
        window: { title: t("Prepared.Title", { name: commander.name }), icon: "fa-solid fa-chess" },
        content: `<div class="pnca-squad"><p>${esc(t("Prepared.Intro", { max }))}</p><div class="pnca-checks">${rows}</div>${ballista}</div>`,
        buttons: [
            {
                action: "save",
                label: t("Prepared.Save"),
                default: true,
                callback: (_event, button) => ({
                    prepared: [...button.form.querySelectorAll('input[name="tactic"]:checked')].map((i) => i.value),
                    ballista: [...button.form.querySelectorAll('input[name="carrier"]:checked')].map((i) => i.value),
                }),
            },
            { action: "cancel", label: t("Squad.NotNow"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!result) return null;
    let picked = result.prepared;
    if (picked.length > max) {
        ui.notifications?.warn(t("Prepared.TooMany", { max }));
        picked = picked.slice(0, max);
    }
    await C.saveState(commander, { prepared: picked, ballista: picked.includes("insta-ballista") ? result.ballista : [] });
    const names = folio.filter((i) => picked.includes(C.slugOf(i))).map((i) => i.name);
    await postNote(`<div class="nga-note-title">${esc(t("Prepared.Posted", { name: commander.name }))}</div><ul class="nga-lines">${names.map((n) => `<li>${esc(n)}</li>`).join("") || `<li>${esc(t("Squad.None"))}</li>`}</ul>`, { actor: commander });
    return picked;
}
onAsk("cmdPickTactics", async ({ actor }) => {
    const doc = await fromUuid(actor).catch(() => null);
    return doc ? !!(await pickTactics(doc)) : false;
});

/** Using a tactic that isn't prepared: ask the commander's player first. Resolves to true to go on */
export async function confirmUnprepared(commander, item) {
    if (!on("cmdPrepared")) return true;
    const prepared = preparedOf(commander);
    if (!prepared || prepared.includes(C.slugOf(item))) return true;
    const answer = await DialogV2()?.wait({
        window: { title: item.name, icon: "fa-solid fa-chess" },
        content: `<p>${esc(t("Prepared.NotPrepared", { tactic: item.name }))}</p>`,
        buttons: [
            { action: "go", label: t("Prepared.UseAnyway"), callback: () => true },
            { action: "stop", label: t("Signal.Cancel"), default: true, callback: () => false },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => true);
    return answer !== false;
}

/** Insta-Ballista signals only the squadmates chosen when it was prepared */
export function squadForTactic(commander, slug, squad) {
    if (slug !== "insta-ballista" || !on("cmdBallista")) return squad;
    const chosen = C.stateOf(commander).ballista;
    return chosen?.length ? squad.filter((a) => chosen.includes(a.uuid)) : squad;
}

/* -------------------------------------------- */
/*  Rolling initiative                          */
/* -------------------------------------------- */

/** The commander's own client: they rolled initiative */
export async function onInitiative(message) {
    const commander = message.actor;
    if (!commander?.isOwner || !isCommander(commander)) return;
    if (on("cmdRapidAssessment") && C.hasFeat(commander, "rapid-assessment")) await rapidAssessment(commander).catch((err) => warn("Rapid Assessment", err));
    if (on("cmdAdaptive") && C.hasFeat(commander, "adaptive-stratagem")) await adaptiveStratagem(commander).catch((err) => warn("Adaptive Stratagem", err));
}

/** Enemies in this encounter (the initiative tracker) the commander can see: not hidden, undetected or defeated */
function visibleEnemies(commander) {
    const hiddenSlugs = ["hidden", "undetected", "unnoticed"];
    const combat = game.combat;
    if (!combat) return [];
    const out = [];
    for (const c of combat.combatants?.contents ?? [...(combat.combatants ?? [])]) {
        const tok = c.token ?? (c.tokenId ? canvas?.scene?.tokens?.get?.(c.tokenId) : null);
        if (!tok?.actor || c.defeated || c.hidden || tok.hidden) continue;
        if (!isEnemyOf(commander, tok.actor) || hiddenSlugs.some((s) => tok.actor.hasCondition?.(s))) continue;
        if (!out.includes(tok)) out.push(tok);
    }
    return out;
}

async function rapidAssessment(commander) {
    const enemies = visibleEnemies(commander);
    if (!enemies.length) return;
    // Every skill that can identify the creature picked is rolled (and the commander's Lores): the list shows which
    const skillsFor = (uuid) => {
        const sign = (n) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
        return recallSkillsFor(commander, fromUuidSync(uuid)?.actor).list.map((x) => `${x.label} (${sign(x.mod)})${x.lessApplicable ? ` ${t("Rapid.Harder")}` : ""}`).join(", ");
    };
    const enemyOptions = enemies.map((tok) => `<option value="${esc(tok.uuid)}">${esc(tok.name)}${recallCountOf(tok.actor, commander) ? ` (${esc(t("Rapid.Count", { n: recallCountOf(tok.actor, commander) }))})` : ""}</option>`).join("");
    const answer = await DialogV2()?.wait({
        window: { title: t("Rapid.Title"), icon: "fa-solid fa-magnifying-glass" },
        content: `<p>${esc(t("Rapid.Intro"))}</p>
<div class="form-group"><label>${esc(t("Rapid.Creature"))}</label><select name="creature">${enemyOptions}</select></div>
<div class="pnca-note"><p><strong>${esc(t("Rapid.Rolls"))}</strong> <span class="pnca-recall-skills">${esc(skillsFor(enemies[0].uuid))}</span></p><p>${esc(t("Rapid.LoreNote"))}</p></div>`,
        render: (_event, dialog) => {
            const root = dialog.element ?? dialog;
            const creature = root.querySelector?.('[name="creature"]');
            const skills = root.querySelector?.(".pnca-recall-skills");
            creature?.addEventListener("change", () => {
                if (skills) skills.textContent = skillsFor(creature.value);
            });
        },
        buttons: [
            { action: "go", label: t("Rapid.Roll"), default: true, callback: (_e, button) => ({ creature: button.form.querySelector('[name="creature"]').value }) },
            { action: "skip", label: t("Squad.NotNow"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!answer?.creature) return;
    const target = fromUuidSync(answer.creature);
    if (!target) return;
    try {
        target.object?.setTarget?.(true, { releaseOthers: true, groupSelection: false });
    } catch {
        /* the map isn't open */
    }
    await recallAll(commander, target);
}

async function adaptiveStratagem(commander) {
    const prepared = preparedOf(commander);
    if (!prepared?.length) return;
    const folio = folioOf(commander);
    const swappable = folio.filter((i) => prepared.includes(C.slugOf(i)) && ["expert", "mobility", "offensive"].includes(categoryOf(i)));
    const others = folio.filter((i) => !prepared.includes(C.slugOf(i)));
    if (!swappable.length || !others.length) return;
    const answer = await DialogV2()?.wait({
        window: { title: t("Adaptive.Title"), icon: "fa-solid fa-chess" },
        content: `<p>${esc(t("Adaptive.Intro"))}</p>
<div class="form-group"><label>${esc(t("Adaptive.Out"))}</label><select name="out">${swappable.map((i) => `<option value="${esc(C.slugOf(i))}">${esc(i.name)}</option>`).join("")}</select></div>
<div class="form-group"><label>${esc(t("Adaptive.In"))}</label><select name="in">${others.map((i) => `<option value="${esc(C.slugOf(i))}">${esc(i.name)}</option>`).join("")}</select></div>`,
        buttons: [
            { action: "go", label: t("Adaptive.Swap"), default: true, callback: (_e, button) => ({ out: button.form.querySelector('[name="out"]').value, in: button.form.querySelector('[name="in"]').value }) },
            { action: "skip", label: t("Adaptive.Keep"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!answer?.out || !answer.in) return;
    const next = prepared.map((s) => (s === answer.out ? answer.in : s));
    await C.saveState(commander, { prepared: next });
    const name = (slug) => folio.find((i) => C.slugOf(i) === slug)?.name ?? slug;
    await postNote(`<div class="nga-note-title">${esc(t("Adaptive.Title"))}</div><ul class="nga-lines"><li>${esc(t("Adaptive.Posted", { out: name(answer.out), in: name(answer.in) }))}</li></ul>`, { actor: commander });
}

/* -------------------------------------------- */
/*  Insta-Ballista                              */
/* -------------------------------------------- */

/** The GM, after the squad has answered: the commander makes the ballista's Strike */
export async function ballista(message, data, commander, responders) {
    if (!on("cmdBallista") || !commander) return;
    const helpers = Math.min(4, responders.filter((r) => r.actor && r.actor !== commander).length);
    await askOwner(commander, { kind: "cmdBallista", message: message.id, commander: commander.uuid, target: data.target, helpers }, 300_000).catch(() => null);
}

/** The attack modifier: Dexterity + martial proficiency (+ the item bonus, added separately) */
export function ballistaModifier(commander) {
    const rank = commander?.system?.proficiencies?.attacks?.martial?.rank ?? 0;
    const proficiency = rank > 0 ? rank * 2 + (commander.level ?? 1) : 0;
    const dex = commander?.system?.abilities?.dex?.mod ?? 0;
    return { proficiency, dex };
}

function degreeOf(total, dc, die) {
    let d = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) d = Math.min(3, d + 1);
    else if (die === 1) d = Math.max(0, d - 1);
    return d;
}
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

onAsk("cmdBallista", async ({ commander, target, helpers }) => {
    const actor = await fromUuid(commander).catch(() => null);
    if (!actor) return null;
    let targetDoc = target ? fromUuidSync(target) : null;
    if (!targetDoc?.actor) targetDoc = [...(game.user.targets ?? [])].map((tk) => tk.document).find((d) => d?.actor && isEnemyOf(actor, d.actor)) ?? null;
    if (!targetDoc?.actor) {
        ui.notifications?.warn(t("Ballista.TargetFirst"));
        return null;
    }
    const go = await DialogV2()?.wait({
        window: { title: t("Ballista.Title"), icon: "fa-solid fa-crosshairs" },
        content: `<p>${esc(t("Ballista.Ask", { name: targetDoc.name, n: helpers }))}</p>`,
        buttons: [
            { action: "fire", label: t("Ballista.Fire"), default: true, icon: "fa-solid fa-dice-d20", callback: () => true },
            { action: "no", label: t("Prompt.No"), callback: () => false },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => true);
    if (!go) return null;
    return rollBallista(actor, targetDoc, helpers);
});

export async function rollBallista(commander, targetDoc, helpers) {
    const { proficiency, dex } = ballistaModifier(commander);
    const ac = targetDoc.actor?.armorClass?.value ?? targetDoc.actor?.system?.attributes?.ac?.value ?? null;
    const label = t("Ballista.Title");
    const selfToken = tokenOf(commander);
    const far = selfToken && distanceBetween(selfToken.document ?? selfToken, targetDoc) > 200;
    let degree = null;
    // The system's own check, so hero points and modifiers work; a plain roll when it isn't there
    try {
        const P = game.pf2e;
        if (P?.Check?.roll && P?.CheckModifier && P?.Modifier) {
            const mods = [
                new P.Modifier({ slug: "dex", label: CONFIG.PF2E?.abilities?.dex ?? "Dexterity", modifier: dex, type: "ability" }),
                new P.Modifier({ slug: "proficiency", label: game.i18n.localize("PF2E.ProficiencyLabel") || "Proficiency", modifier: proficiency, type: "proficiency" }),
            ];
            if (helpers > 0) mods.push(new P.Modifier({ slug: "insta-ballista", label: t("Ballista.Helpers"), modifier: helpers, type: "item" }));
            const check = new P.CheckModifier(label, { modifiers: [] }, mods);
            const roll = await P.Check.roll(check, {
                actor: commander,
                token: selfToken?.document ?? selfToken ?? null,
                target: { actor: targetDoc.actor, token: targetDoc },
                type: "attack-roll",
                title: label,
                dc: Number.isFinite(ac) ? { value: ac, slug: "ac" } : null,
                domains: ["attack", "attack-roll", "ranged-attack-roll", "strike-attack-roll"],
                options: new Set(["action:strike", "item:ranged", "pnca:insta-ballista"]),
                traits: [],
                skipDialog: true,
            });
            if (roll) degree = typeof roll.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll.options?.degreeOfSuccess ?? null;
            else return null;
        }
    } catch (err) {
        warn("Insta-Ballista check", err);
    }
    if (degree === null) {
        const roll = await new Roll(`1d20 + ${dex + proficiency + helpers}`).evaluate();
        const die = roll.dice?.[0]?.total;
        degree = Number.isFinite(ac) ? degreeOf(roll.total, ac, die) : 2;
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: commander }), flavor: `<strong>${esc(label)}</strong>` }).catch(() => {});
    }
    if (far) await postNote(`<p>${esc(t("Ballista.Far", { name: targetDoc.name }))}</p>`, { actor: commander });
    if (degree >= 2) await asGM({ action: "cmdBallistaDamage", commander: commander.uuid, target: targetDoc.uuid, crit: degree === 3 });
    return { degree, outcome: DEGREES[degree] };
}

onGM("cmdBallistaDamage", async ({ commander, target, crit }) => {
    const actor = await fromUuid(commander).catch(() => null);
    const tok = fromUuidSync(target);
    const DamageRoll = damageRollClass();
    if (!tok?.actor || !DamageRoll) return 0;
    const roll = await new DamageRoll("{10d12[piercing]}").evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `<strong>${esc(t(crit ? "Ballista.DamageCrit" : "Ballista.Damage"))}</strong>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    const applied = crit ? (roll.alter?.(2, 0) ?? roll) : roll;
    await applyRoll(applied, tok, { origin: actor, outcome: crit ? "criticalSuccess" : "success" });
    return Math.floor(applied.total);
});

/* -------------------------------------------- */
/*  Seek and Destroy                            */
/* -------------------------------------------- */

const sdEffectOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.seekDestroy);

/** The GM: a squadmate signalled by Seek and Destroy succeeded at Seek. Who did they find? */
export async function onSeek(message) {
    if (!on("cmdSeekDestroy") || !isActiveGM()) return;
    const ctx = ctxOf(message);
    if (!["perception-check", "skill-check", "check"].includes(ctx?.type) || !(ctx.options ?? []).includes("action:seek") || !HIT.includes(ctx.outcome)) return;
    const seeker = message.actor;
    const tactic = C.recentTactics().find((m) => m.flags[MOD].tactic.slug === "seek-and-destroy" && m.flags[MOD].tactic.signalled.some((s) => C.actorOf(s.actor) === seeker));
    if (!tactic) return;
    const data = tactic.flags[MOD].tactic;
    const commander = C.actorOf(data.commander);
    const enemies = (canvas?.scene?.tokens ?? []).filter((tok) => tok.actor && isEnemyOf(seeker, tok.actor));
    if (!enemies.length) return;
    const wasHidden = (tok) => ["hidden", "undetected", "unnoticed"].some((s) => tok.actor.hasCondition?.(s));
    const rows = enemies.map((tok) => `<label class="pnca-check"><input type="checkbox" name="found" value="${esc(tok.uuid)}"${wasHidden(tok) ? " checked" : ""}> <img src="${esc(tok.texture?.src ?? tok.actor.img)}" alt=""> <span>${esc(tok.name)}</span></label>`).join("");
    const found = await DialogV2()?.wait({
        window: { title: t("SeekDestroy.Title", { name: seeker.name }), icon: "fa-solid fa-eye" },
        content: `<p>${esc(t("SeekDestroy.Ask", { name: seeker.name }))}</p><div class="pnca-checks">${rows}</div>`,
        buttons: [
            { action: "go", label: t("SeekDestroy.Mark"), default: true, callback: (_e, button) => [...button.form.querySelectorAll('input[name="found"]:checked')].map((i) => i.value) },
            { action: "none", label: t("SeekDestroy.None"), callback: () => [] },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => []);
    await markFound(seeker, commander, found ?? [], tactic.item);
}

export async function markFound(seeker, commander, found, item) {
    if (!found.length) return null;
    const old = sdEffectOf(seeker);
    if (old) await old.delete().catch(() => {});
    const value = Math.max(1, Math.floor((commander?.level ?? 2) / 2));
    const marks = found.map((uuid, i) => ({ key: "TokenMark", slug: `pnca-found-${i}`, uuid }));
    const predicate = [{ or: found.map((_u, i) => `target:mark:pnca-found-${i}`) }];
    return C.effectOn(seeker, {
        name: t("SeekDestroy.Effect"),
        system: {
            description: { value: `<p>${esc(t("SeekDestroy.EffectText", { n: value }))}</p>` },
            duration: { value: 1, unit: "rounds", expiry: "turn-end", sustained: false },
            rules: [...marks, { key: "FlatModifier", selector: "strike-damage", damageCategory: "precision", value, slug: "pnca-seek-and-destroy", label: t("SeekDestroy.Effect"), predicate }],
        },
        flags: { [MOD]: { seekDestroy: { found } } },
    }, commander, item);
}

/** The GM: a Strike's damage against a creature they found: the bonus was used */
export async function onDamage(message) {
    const ctx = ctxOf(message);
    if (ctx?.type !== "damage-roll" || !on("cmdSeekDestroy")) return;
    const effect = sdEffectOf(message.actor);
    const target = ctx.target?.token;
    if (effect && target && effect.flags[MOD].seekDestroy.found.includes(target)) await effect.delete().catch(() => {});
}

/* -------------------------------------------- */
/*  Protective Screen                           */
/* -------------------------------------------- */

const screenOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.screen);

/** The GM, after the squadmate's Stride: who they ended next to gets the screen */
export async function screen(message, data, commander, responders) {
    if (!on("cmdScreen")) return;
    const mover = responders.find((r) => r.actor && r.actor !== commander) ?? responders[0];
    if (!mover?.token) return;
    const squad = [commander, ...squadOf(commander)].filter((a) => a && a !== mover.actor);
    const near = squad.map((a) => tokenOf(a)).map((tk) => tk?.document ?? tk).filter((tk) => tk && distanceBetween(mover.token, tk) <= 5);
    if (!near.length) {
        await postNote(`<p>${esc(t("Screen.NoOne", { name: mover.token.name }))}</p>`, { actor: commander });
        return;
    }
    let chosen = near[0];
    if (near.length > 1) {
        const pick = await askOwner(mover.actor, { kind: "cmdScreenPick", options: near.map((tk) => ({ uuid: tk.uuid, name: tk.name })), name: mover.token.name }, 120_000).catch(() => null);
        chosen = near.find((tk) => tk.uuid === pick) ?? near[0];
    }
    await protect(chosen, mover.token, commander, message.item);
}

onAsk("cmdScreenPick", async ({ options, name }) => DialogV2()?.wait({
    window: { title: t("Screen.Title"), icon: "fa-solid fa-shield-halved" },
    content: `<p>${esc(t("Screen.Pick", { name }))}</p>`,
    buttons: options.map((o, i) => ({ action: `o${i}`, label: o.name, default: i === 0, callback: () => o.uuid })),
    rejectClose: false,
    modal: false,
}).catch(() => null));

export async function protect(tokenDoc, byToken, commander, item) {
    const old = screenOf(tokenDoc.actor);
    if (old) await old.delete().catch(() => {});
    await C.effectOn(tokenDoc.actor, {
        name: t("Screen.Effect", { name: byToken.name }),
        system: { description: { value: `<p>${esc(t("Screen.EffectText", { name: byToken.name }))}</p>` }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false } },
        flags: { [MOD]: { screen: { by: byToken.uuid, made: `${roundKey() ?? ""}:${game.combat?.turn ?? ""}` } } },
    }, commander, item);
    await postNote(`<p>${esc(t("Screen.Posted", { name: tokenDoc.name, by: byToken.name }))}</p>`, { actor: commander });
}

/** End of a turn: the screen lasts until the end of the screened creature's next turn */
export async function onEndTurn(combatant) {
    const effect = screenOf(combatant?.actor);
    if (!effect) return;
    const now = `${roundKey() ?? ""}:${game.combat?.turn ?? ""}`;
    if (effect.flags[MOD].screen.made === now) return;
    await effect.delete().catch(() => {});
}

/* -------------------------------------------- */
/*  For Talmandor! For Freedom!                 */
/* -------------------------------------------- */

const TALMANDOR_CONDITIONS = ["clumsy", "controlled", "fleeing", "frightened", "grabbed", "immobilized", "paralyzed", "restrained", "slowed", "stunned"];

/** What on this creature could be counteracted: listed conditions, and mental effects */
export function counteractable(actor) {
    const out = [];
    for (const c of actor?.itemTypes?.condition ?? []) {
        if (TALMANDOR_CONDITIONS.includes(c.slug ?? C.slugOf(c))) out.push(c);
    }
    for (const e of [...(actor?.itemTypes?.effect ?? []), ...(actor?.itemTypes?.affliction ?? [])]) {
        if (e.flags?.[MOD]?.commander) continue;
        if ((e.system?.traits?.value ?? []).includes("mental")) out.push(e);
    }
    return out;
}

/** A guess at an effect's counteract rank and DC from where it came from (the GM can change it) */
export function counteractGuess(item) {
    const origin = item?.origin ?? (item?.system?.context?.origin?.actor ? fromUuidSync(item.system.context.origin.actor) : null);
    const source = item?.system?.context?.origin?.item ? fromUuidSync(item.system.context.origin.item) : null;
    const granter = item?.flags?.pf2e?.grantedBy?.id ? item.actor?.items?.get?.(item.flags.pf2e.grantedBy.id) : null;
    if (granter && granter !== item) {
        const g = counteractGuess(granter);
        if (g.rank !== null) return g;
    }
    if (source?.type === "spell") {
        const rank = source.rank ?? source.system?.location?.heightenedLevel ?? source.system?.level?.value ?? null;
        const dc = origin?.spellDC?.value ?? origin?.system?.attributes?.spellDC?.value ?? (origin ? levelDC(origin.level) : null);
        return { rank, dc };
    }
    if (origin) return { rank: rankOfLevel(origin.level), dc: levelDC(origin.level) };
    const level = item?.system?.level?.value;
    if (Number.isFinite(level)) return { rank: rankOfLevel(level), dc: levelDC(level) };
    return { rank: null, dc: null };
}

/** Did the counteract check work? */
export function counteracts(degree, myRank, theirRank) {
    if (degree === 3) return theirRank <= myRank + 3;
    if (degree === 2) return theirRank <= myRank + 1;
    if (degree === 1) return theirRank < myRank;
    return false;
}

/** The GM, after the tactic is used */
export async function talmandor(message, data, commander) {
    if (!on("cmdTalmandor") || !commander) return;
    const creatures = data.signalled.map((s) => fromUuidSync(s.token) ?? tokenOf(C.actorOf(s.actor))?.document).filter((tk) => tk?.actor);
    const lists = creatures.map((tok) => ({ token: tok.uuid, name: tok.name, items: counteractable(tok.actor).map((i) => ({ uuid: i.uuid, name: i.name })) })).filter((c) => c.items.length);
    if (!lists.length) {
        await postNote(`<p>${esc(t("Talmandor.Nothing"))}</p>`, { actor: commander });
        return;
    }
    // The commander picks one per creature
    const picks = await askOwner(commander, { kind: "cmdTalmandorPick", lists }, 300_000).catch(() => null);
    const chosen = (picks ?? []).map((uuid) => fromUuidSync(uuid)).filter(Boolean);
    if (!chosen.length) return;
    // The GM checks each one's rank and DC
    const checked = await gmCounteractDCs(chosen);
    if (!checked?.length) return;
    const myRank = rankOfLevel(commander.level);
    const degrees = await askOwner(commander, { kind: "cmdTalmandorRoll", commander: commander.uuid, list: checked.map((c) => ({ uuid: c.item.uuid, name: c.item.name, holder: c.item.actor?.name ?? "", dc: c.dc })) }, 300_000).catch(() => null);
    const lines = [];
    for (const [i, c] of checked.entries()) {
        const degree = degrees?.[i];
        if (typeof degree !== "number") {
            lines.push(t("Talmandor.NotRolled", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
            continue;
        }
        if (counteracts(degree, myRank, c.rank)) {
            await removeWithGranter(c.item);
            lines.push(t("Talmandor.Ended", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
        } else lines.push(t("Talmandor.Stays", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
    }
    await postNote(`<div class="nga-note-title">${esc(message.item?.name ?? "")}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`, { actor: commander });
}

async function removeWithGranter(item) {
    const actor = item.actor;
    const granterId = item.flags?.pf2e?.grantedBy?.id;
    const granter = granterId ? actor?.items?.get?.(granterId) : null;
    await item.delete().catch(() => {});
    if (granter && ["effect", "affliction"].includes(granter.type)) await granter.delete().catch(() => {});
}

onAsk("cmdTalmandorPick", async ({ lists }) => {
    const rows = lists.map((c, i) => `<div class="form-group"><label>${esc(c.name)}</label><select name="c${i}"><option value="">${esc(t("Talmandor.Nothing1"))}</option>${c.items.map((it, j) => `<option value="${esc(it.uuid)}"${j === 0 ? " selected" : ""}>${esc(it.name)}</option>`).join("")}</select></div>`).join("");
    return DialogV2()?.wait({
        window: { title: t("Talmandor.Title"), icon: "fa-solid fa-flag" },
        content: `<p>${esc(t("Talmandor.Pick"))}</p>${rows}`,
        buttons: [
            { action: "go", label: t("Talmandor.Go"), default: true, callback: (_e, button) => lists.map((_c, i) => button.form.querySelector(`[name="c${i}"]`).value).filter(Boolean) },
            { action: "skip", label: t("Squad.NotNow"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
});

async function gmCounteractDCs(items) {
    const guesses = items.map((item) => ({ item, ...counteractGuess(item) }));
    const rows = guesses.map((g, i) => `<li class="pnca-ct-row"><span class="pnca-ct-name">${esc(g.item.name)} <span class="nga-muted">${esc(g.item.actor?.name ?? "")}</span></span>
<label>${esc(t("Talmandor.Rank"))} <input type="number" name="r${i}" value="${g.rank ?? ""}" min="0" max="10"></label>
<label>${esc(t("Talmandor.DC"))} <input type="number" name="d${i}" value="${g.dc ?? ""}" min="1" max="60"></label></li>`).join("");
    const result = await DialogV2()?.wait({
        window: { title: t("Talmandor.GMTitle"), icon: "fa-solid fa-flag" },
        content: `<p>${esc(t("Talmandor.GMIntro"))}</p><ul class="pnca-ct">${rows}</ul>`,
        buttons: [
            { action: "go", label: t("Talmandor.GMGo"), default: true, callback: (_e, button) => guesses.map((_g, i) => ({ rank: Number(button.form.querySelector(`[name="r${i}"]`).value), dc: Number(button.form.querySelector(`[name="d${i}"]`).value) })) },
            { action: "skip", label: t("Signal.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!result) return null;
    return guesses.map((g, i) => ({ item: g.item, rank: result[i].rank, dc: result[i].dc })).filter((g) => Number.isFinite(g.dc) && g.dc > 0 && Number.isFinite(g.rank));
}

onAsk("cmdTalmandorRoll", async ({ commander, list }) => {
    const actor = await fromUuid(commander).catch(() => null);
    const lore = actor?.skills?.["warfare-lore"] ?? actor?.getStatistic?.("warfare-lore") ?? null;
    if (!lore) {
        ui.notifications?.warn(t("Talmandor.NoLore"));
        return null;
    }
    const out = [];
    for (const entry of list) {
        const target = fromUuidSync(entry.uuid);
        const roll = await lore.roll({ dc: { value: entry.dc }, label: t("Talmandor.RollLabel", { name: entry.name, holder: entry.holder }), extraRollOptions: ["action:counteract"], item: target ?? null, skipDialog: true }).catch(() => null);
        const degree = typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll?.options?.degreeOfSuccess;
        out.push(typeof degree === "number" ? degree : null);
    }
    return out;
});

/* -------------------------------------------- */
/*  Passage of Lines                            */
/* -------------------------------------------- */

/** Willing allies next to this squadmate they could swap with */
export function swapPartners(token, actor) {
    if (!on("cmdPassage") || !token) return [];
    return (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && tk !== token && tk.uuid !== token.uuid && !isEnemyOf(actor, tk.actor) && distanceBetween(token, tk) <= 5);
}

onGM("cmdSwap", async ({ a, b }) => {
    const ta = fromUuidSync(a);
    const tb = fromUuidSync(b);
    if (!ta || !tb || ta.parent !== tb.parent) return false;
    const pa = { x: ta.x, y: ta.y };
    const pb = { x: tb.x, y: tb.y };
    await ta.parent.updateEmbeddedDocuments("Token", [{ _id: ta.id, ...pb }, { _id: tb.id, ...pa }], { animate: false, teleport: true }).catch((err) => warn("Passage of Lines", err));
    return true;
});

/* -------------------------------------------- */
/*  Bloody Guillotine: those who saw it         */
/* -------------------------------------------- */

/** Can this token see that one? (Walls that block sight between their centres) */
export function canSee(viewer, target) {
    try {
        const backend = CONFIG.Canvas?.polygonBackends?.sight;
        const a = viewer.object?.center ?? viewer.center;
        const b = target.object?.center ?? target.center;
        if (!backend?.testCollision || !a || !b) return true;
        return !backend.testCollision(a, b, { type: "sight", mode: "any" });
    } catch {
        return true;
    }
}

export function witnessesOf(commander, killed) {
    const dead = new Set(killed.map((tk) => tk.uuid));
    return (canvas?.scene?.tokens ?? []).filter((tok) => {
        const a = tok.actor;
        if (!a || dead.has(tok.uuid) || !isEnemyOf(commander, a) || a.isDead || a.hasCondition?.("unconscious") || a.hasCondition?.("blinded")) return false;
        return killed.some((k) => canSee(tok, k));
    });
}

/** The GM: creatures Bloody Guillotine killed; the enemies who saw it save against the class DC */
export async function guillotine(message, commander, killed) {
    if (!on("cmdGuillotine") || !killed.length || !isActiveGM()) return;
    const witnesses = witnessesOf(commander, killed);
    if (!witnesses.length) return;
    const rows = witnesses.map((tok) => `<label class="pnca-check"><input type="checkbox" name="w" value="${esc(tok.uuid)}" checked> <img src="${esc(tok.texture?.src ?? tok.actor.img)}" alt=""> <span>${esc(tok.name)}</span></label>`).join("");
    const picked = await DialogV2()?.wait({
        window: { title: t("Guillotine.Title"), icon: "fa-solid fa-skull" },
        content: `<p>${esc(t("Guillotine.Ask"))}</p><div class="pnca-checks">${rows}</div>`,
        buttons: [
            { action: "go", label: t("Guillotine.Go"), default: true, callback: (_e, button) => [...button.form.querySelectorAll('input[name="w"]:checked')].map((i) => i.value) },
            { action: "none", label: t("Guillotine.None"), callback: () => [] },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => witnesses.map((tk) => tk.uuid));
    const tokens = (picked ?? []).map((u) => fromUuidSync(u)).filter(Boolean);
    if (!tokens.length) return;
    const card = await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: commander }),
        content: `<div class="pnca-note"><div class="nga-note-title">${esc(t("Guillotine.Card"))}</div><p>${esc(t("Guillotine.CardText"))}</p></div>`,
        flags: { [MOD]: { bannerSave: { slug: "guillotine-witnesses", commander: commander.uuid } } },
    }).catch(() => null);
    if (card) await startSaves(game.messages.get(card.id) ?? card, tokens);
}

export const _test = { levelDC, preparedMax, folioOf, categoryOf, counteractable, counteractGuess, counteracts, rollBallista, markFound, protect, swapPartners, witnessesOf };
