/**
 * Kineticist automation.
 *
 * - Elemental Blast: rolls damage on a hit, applies it (the system already doubles a critical in the roll), and
 *   applies the earth, wood and air critical blast junctions the system leaves as notes.
 * - Impulses with saves: rolls NPC saves (targets, or the creatures inside the impulse's area), applies the damage
 *   by degree of success (basic or written-out), the extra damage on a failure/critical failure, and conditions.
 * - Impulse attacks (Magnetic Pinions, Elemental Artillery…): applies the damage to every target hit.
 * - Impulse junctions on 2-action impulses, once per round: earth AC, wood temporary HP, metal retaliation damage
 *   (applied automatically when you're hit), reminders for air and water.
 * - Overflow: the kinetic aura deactivates after an overflow impulse; one overflow impulse per round.
 * - Stance impulses end when the aura deactivates; the aura deactivates when you're knocked out.
 * - Aura stances: Thermal Nimbus, Crowned in Tempest's Fury, Drifting Pollen at the start/end of turns.
 */

import {
    MOD, TOOLBELT, WORKBENCH, DEGREES, SAVE_MULTIPLIER, SAVE_TYPES, AS_FAILURE, AS_SUCCESS,
    setting, t, log, warn, isActiveGM, ctxOf, originOf, esc, stripTags, degreeLabel, moduleActive, otherSetting,
    messagesAround, itemUuidOf, sameSource, toolbeltData, resolveTokens, tokenOfCheckMessage, saveTypeOf,
    isDone, markDone, toolbeltApplied, markToolbeltApplied, postNote,
    applyRoll, postAppliedRoll, rollAndApply, splitAlter, rollSignature, damageRollClass,
    rawDescription, labelToDegree, paragraphsOf, variantLabel, maskTags, unmask, sentencesOf, parseCheckTag, parseDamageTag,
    analyzeDamageText, extractLinks, plainConditions, mergeLinks, mergePlain,
    applyLinksAndConditions, addEffectFromUuid, setConditionAtLeast,
    tokenOf, distanceBetween, roundKey, isEnemyOf, choose,
    pendingTargets, rollInlineDamage, storedSaves, rollSaveQuietly, isPlayerCreature, promptSave,
    takeSnapshot, recordApplied, undoApplied, doneKeys,
} from "./core.js";
import * as Extra from "./kin-extra.js";
import * as More from "./kin-more.js";

export const ELEMENTS = ["air", "earth", "fire", "metal", "water", "wood"];
const UUID = {
    kineticAura: "Compendium.pf2e.feat-effects.Item.pLurcSPQb2gjAzoP",
    earthJunction: "Compendium.pf2e.feat-effects.Item.09oP0FBBAhXOS4JW",
    woodJunction: "Compendium.pf2e.feat-effects.Item.rCsmv66TzQhte4Gp",
    prone: "Compendium.pf2e.conditionitems.Item.j91X7x0XSomq8d60",
    immobilized: "Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe",
    dazzled: "Compendium.pf2e.conditionitems.Item.TkIyaNPgTZFBCCuh",
};
const AURA_SLUG = "effect-kinetic-aura";
const METAL_TYPES = ["acid", "electricity", "piercing"];
const POLLEN_OPTION = `${MOD}:drifting-pollen`;

/* -------------------------------------------- */
/*  Recognizing kineticist messages             */
/* -------------------------------------------- */

export function slugOf(item) {
    if (!item) return null;
    return item.slug ?? item.system?.slug ?? game.pf2e?.system?.sluggify?.(item.name ?? "") ?? null;
}

export function traitsOf(item) {
    return item?.system?.traits?.value ?? [];
}

export function isImpulse(item) {
    return !!item && traitsOf(item).includes("impulse") && (item.type === "feat" || item.type === "action");
}

/** The card posted when an impulse is used (no roll; a self-effect card for stances) */
/** The card posted when an infusion (Weapon, Chain, Two-Element…) is used: not impulses, so not use cards */
function isInfusionCard(message) {
    if ((message?.rolls?.length ?? 0) > 0) return false;
    const ctx = ctxOf(message);
    if (ctx && ctx.type !== "self-effect") return false;
    return traitsOf(message?.item).includes("infusion") && ["feat", "action"].includes(message.item?.type);
}

export function isUseCard(message) {
    if ((message?.rolls?.length ?? 0) > 0) return false;
    const ctx = ctxOf(message);
    if (ctx && ctx.type !== "self-effect") return false;
    if (message?.flags?.pf2e?.appliedDamage || message?.flags?.[MOD]?.display) return false;
    // Only the system's own item/action card, not a note or another message that names the impulse
    const html = message?.content;
    if (typeof html === "string" && html.length && !(/\bchat-card\b/.test(html) && /\b(?:item|action)-card\b/.test(html))) return false;
    return isImpulse(message.item);
}

function blastRollOf(message) {
    return (message?.rolls ?? []).find((r) => r?.options?.action === "elemental-blast") ?? null;
}

/** An Elemental Blast attack: { element, damageType, melee, actionCost } */
function blastAttackInfo(message) {
    if (ctxOf(message)?.type !== "attack-roll") return null;
    const roll = blastRollOf(message);
    if (!roll) return null;
    const [element, damageType, meleeOrRanged, cost] = String(roll.options.identifier ?? "").split(".");
    if (!element || !damageType) return null;
    return { element, damageType, melee: meleeOrRanged === "melee", actionCost: Number(cost) || 1 };
}

function isBlastDamage(message) {
    const ctx = ctxOf(message);
    return ctx?.type === "damage-roll" && (ctx.options ?? []).includes("action:elemental-blast");
}

/** The use card an impulse save/attack/damage message belongs to (the message itself if none) */
export function groupOf(message) {
    if (isUseCard(message)) return message;
    const { list, index } = messagesAround(message);
    for (let i = index; i >= 0 && i >= index - 150; i--) {
        const candidate = list[i];
        if (isUseCard(candidate) && sameSource(candidate, message)) return candidate;
    }
    return message;
}

/** Index just past the last message of this use (stops at the next use of the same impulse) */
function groupEnd(group, list, index) {
    if (!isUseCard(group)) return list.length;
    for (let i = index + 1; i < list.length; i++) {
        if (isUseCard(list[i]) && sameSource(list[i], group)) return i;
    }
    return list.length;
}

function groupMessages(group) {
    const { list, index } = messagesAround(group);
    return list.slice(index, groupEnd(group, list, index)).filter((m) => m === group || sameSource(m, group));
}

function impulseItemOf(message) {
    const item = message?.item;
    if (isImpulse(item)) return item;
    const uuid = itemUuidOf(message);
    let doc = null;
    try {
        doc = uuid ? fromUuidSync(uuid) : null;
    } catch {
        doc = null;
    }
    return isImpulse(doc) ? doc : null;
}

/** Nuroch's General Automations: the save, target and area engine */
const ENGINE = "nurochs-general-automations";
const RTH = "pf2e-target-helper";
const RTH_DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

/** Reyzor's PF2e Target Helper: its save rows on a card, and whether it rolls a creature's save itself */
function rthRows(message) {
    return game.modules.get(RTH)?.active ? message?.flags?.[RTH]?.saves?.targets ?? null : null;
}
function rthOutcome(value) {
    if (typeof value === "number") return RTH_DEGREES[value] ?? null;
    if (typeof value !== "string" || !value) return null;
    if (RTH_DEGREES.includes(value)) return value;
    const camel = value.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return RTH_DEGREES.includes(camel) ? camel : null;
}
function rthAutoRolls(message, tokenId, npc) {
    if (!rthRows(message)?.[tokenId]) return false;
    let mode;
    try {
        mode = game.settings.get(RTH, "multipleTargetAutoRoll");
    } catch {
        mode = undefined;
    }
    if (!mode || mode === "no") return false;
    return mode === "npc" ? npc : true;
}

function targetsFor(message, group) {
    const sources = [
        message?.flags?.[MOD]?.targets,
        message?.flags?.[ENGINE]?.targets,
        toolbeltData(message)?.targets,
        group?.flags?.[MOD]?.targets,
        group?.flags?.[MOD]?.areaTargets,
        group?.flags?.[ENGINE]?.targets,
        toolbeltData(group)?.targets,
        ctxOf(message)?.target?.token ? [ctxOf(message).target.token] : null,
    ];
    const tokens = [];
    for (const source of sources) {
        for (const tok of resolveTokens(source)) if (!tokens.some((x) => x.uuid === tok.uuid)) tokens.push(tok);
        if (tokens.length && source !== group?.flags?.[MOD]?.targets) break;
    }
    return tokens;
}

/* -------------------------------------------- */
/*  Reading an impulse                          */
/* -------------------------------------------- */

const analysisCache = new Map();

const CRIT_FAIL = /critically fail(?:s|ed)?\b|critical failure/;
const FAIL = /\bfail(?:s|ed)?\b|\bfailure\b|unless (?:it|they|the (?:creature|target)) succeeds?/;

function degreeMarks(plain) {
    const critFail = CRIT_FAIL.test(plain);
    const failText = plain.replace(/critical(?:ly)? fail\w*|critical failure/g, " ");
    const fail = FAIL.test(failText);
    const critHit = /critical hit|critically hits?/.test(plain);
    const hit = /\bon a (?:hit|success)\b|\bdamage on a hit\b/.test(plain);
    const outside = plain.replace(/\([^()]*\)/g, " ");
    const multi = new Set(outside.match(/\bon a (?:critical )?(?:success|failure)\b/g) ?? []).size >= 2;
    return { critFail, fail, critHit, hit, multi };
}

function clauseDegree(plain) {
    if (/critical success|critically succeeds?/.test(plain)) return "criticalSuccess";
    if (/critical failure|critically fails?/.test(plain)) return "criticalFailure";
    if (/\bsuccess\b|\bsucceeds?\b/.test(plain)) return "success";
    if (/\bfailure\b|\bfails?\b/.test(plain)) return "failure";
    return null;
}

/** Drop "(… on a critical failure)" asides so a failure doesn't pick up the critical failure's value */
function withoutCriticalAsides(maskedSentence, tags) {
    return maskedSentence.replace(/\(([^()]*)\)/g, (whole, inner) =>
        /critical/.test(stripTags(unmask(inner, tags)).toLowerCase()) ? " " : whole,
    );
}

/**
 * Read an impulse's text once: its saves, each @Damage link (and what it's for), the conditions it imposes by
 * degree of success, its variants (Shards/Spines…), and whether it makes impulse attack rolls.
 */
export function analyzeImpulse(item) {
    const html = rawDescription(item);
    const key = `${item?.uuid ?? item?.name}|${html.length}|${html.slice(0, 80)}`;
    if (analysisCache.has(key)) return analysisCache.get(key);

    const a = { saves: [], links: [], effects: [], sections: {}, variants: [], attack: false, name: item?.name ?? "" };
    const addSave = (save) => {
        if (!a.saves.some((s) => s.type === save.type && s.basic === save.basic)) {
            a.saves.push({ type: save.type, basic: save.basic, against: save.against ?? null, textual: !!save.textual });
        }
    };
    let firstNonBasic = null;
    let lastSave = null;
    const hitCandidates = [];

    for (const p of paragraphsOf(html)) {
        const degree = labelToDegree(p.label ?? "");
        const body = p.html.replace(/^\s*<strong>[^<]*<\/strong>\s*:?/, "");
        if (degree) {
            a.sections[degree] = `${a.sections[degree] ?? ""} ${body}`;
            continue;
        }
        const variant = variantLabel(p.label);
        if (p.label && !variant) {
            if (/^(?:level|heightened|trigger|requirements?|frequency|cost|prerequisites?)\b/i.test(p.label)) continue;
        }
        if (variant && !a.variants.includes(variant)) a.variants.push(variant);

        const { text, tags } = maskTags(variant ? body : p.html);
        let paragraphSave = null;
        for (const sentence of sentencesOf(text)) {
            const found = [...sentence.matchAll(/\u0001(\d+)\u0002/g)].map((m) => ({ tag: tags[Number(m[1])], at: m.index, len: m[0].length }));
            const checks = found.filter((x) => x.tag.kind === "Check").map((x) => parseCheckTag(x.tag.inner));
            if (checks.some((c) => c.type === "impulse")) a.attack = true;
            const saveChecks = checks.filter((c) => SAVE_TYPES.includes(c.type));
            const plain = stripTags(unmask(sentence, tags)).toLowerCase();
            const textual = plain.match(/\bbasic (reflex|fortitude|will) save/);
            const save = saveChecks[0]
                ? { type: saveChecks[0].type, basic: saveChecks[0].basic, against: saveChecks[0].against }
                : textual
                  ? { type: textual[1], basic: true, against: null, textual: true }
                  : null;
            for (const c of saveChecks) addSave(c);
            if (textual && !saveChecks.length) addSave(save);
            if (save) paragraphSave = save;
            if (save && !save.textual) lastSave = save;
            if (save && !save.basic) firstNonBasic ??= save;
            const marks = degreeMarks(plain);
            const effectSave = save ?? paragraphSave;

            // Damage links in this sentence
            const damages = found.filter((x) => x.tag.kind === "Damage");
            damages.forEach((d, k) => {
                const info = parseDamageTag(d.tag.inner);
                const prevEnd = k > 0 ? damages[k - 1].at + damages[k - 1].len : 0;
                const before = stripTags(unmask(sentence.slice(prevEnd, d.at), tags)).toLowerCase();
                const afterAll = stripTags(unmask(sentence.slice(d.at + d.len, damages[k + 1]?.at ?? sentence.length), tags)).toLowerCase();
                const after = afterAll.split(/[,;.]|\band\b/)[0];
                const near = `${before} | ${after}`;
                const critFailNear = CRIT_FAIL.test(near);
                const failNear = FAIL.test(near.replace(/critical(?:ly)? fail\w*|critical failure/g, " "));
                // "A metal creature that fails…": only some creatures, so it's left to the GM
                const qualified = /\b(?:a|an|any|each)\s+(?!creature\b|target\b)[\w-]+\s+creature\b|\bif (?:it|the creature|the target) (?:is|has)\b/.test(before);
                const inherited = save ?? (variant ? lastSave : null);
                let role;
                if (info.healing) role = "heal";
                else if (critFailNear) role = "critFail";
                else if (failNear && (save || paragraphSave || lastSave)) role = "fail";
                else if (inherited) role = "save";
                else if (marks.critFail && !marks.fail) role = "critFail";
                else if (marks.fail && paragraphSave) role = "fail";
                else if (marks.hit || marks.critHit) role = "hit";
                else role = "other";
                const linkSave = save ?? paragraphSave ?? (variant ? lastSave : null) ?? (role === "fail" || role === "critFail" ? lastSave : null);
                const link = {
                    ...info, raw: d.tag.raw, role, saveType: linkSave?.type ?? null, basic: !!(role === "save" ? inherited?.basic : linkSave?.basic),
                    textualSave: !!(inherited?.textual), conditional: qualified && role !== "save", variant, text: plain,
                };
                a.links.push(link);
                if (role === "hit") hitCandidates.push(link);
            });

            // Conditions and effects this sentence imposes, by degree
            const unmasked = unmask(sentence, tags);
            const imposes = /@UUID\[/.test(unmasked) || plainConditions(unmasked).length > 0;
            if (!imposes) continue;
            if (marks.multi) {
                for (const clause of sentence.split(/,\s*(?:or\s+)?|;\s*/)) {
                    const clausePlain = stripTags(unmask(clause, tags)).toLowerCase();
                    const deg = clauseDegree(clausePlain);
                    if (deg) a.effects.push({ kind: "save", degrees: [deg], html: unmask(clause, tags), saveType: effectSave?.type ?? null, variant });
                }
            } else if (marks.critFail && !marks.fail) {
                a.effects.push({ kind: "save", degrees: ["criticalFailure"], html: unmasked, saveType: effectSave?.type ?? null, variant });
            } else if (marks.fail) {
                a.effects.push({ kind: "save", degrees: ["failure"], html: unmask(withoutCriticalAsides(sentence, tags), tags), saveType: effectSave?.type ?? null, variant });
                a.effects.push({ kind: "save", degrees: ["criticalFailure"], html: unmasked, saveType: effectSave?.type ?? null, variant });
            } else if ((marks.hit || marks.critHit) && !save) {
                a.effects.push({ kind: "attack", degrees: marks.critHit && !marks.hit ? ["criticalSuccess"] : ["success", "criticalSuccess"], html: unmasked, saveType: null, variant });
            }
        }
    }

    // Damage "on a hit" only counts as an attack's damage when the impulse makes impulse attack rolls
    for (const link of hitCandidates) link.role = a.attack ? "attack" : "other";
    if (a.attack) {
        // "The target takes X damage on a hit" may not say "on a hit" right next to the link: the first plain damage is the hit
        const first = a.links.find((l) => l.role === "other" && !l.persistent);
        if (first && !a.links.some((l) => l.role === "attack")) first.role = "attack";
    }

    // Written-out degree sections
    const sectionSave = firstNonBasic ?? a.saves[0] ?? null;
    a.sectionSave = sectionSave?.type ?? null;
    for (const [degree, sectionHtml] of Object.entries(a.sections)) {
        a.effects.push({ kind: "save", degrees: [degree], html: sectionHtml, saveType: a.sectionSave, variant: null, section: true });
        const { tags } = maskTags(sectionHtml);
        for (const tag of tags.filter((x) => x.kind === "Damage")) {
            const info = parseDamageTag(tag.inner);
            a.links.push({ ...info, raw: tag.raw, role: "section", degree, saveType: a.sectionSave, basic: false, variant: null, text: stripTags(sectionHtml).toLowerCase() });
        }
    }

    // Winter Sleet's own save is about slipping (handled as Prone); its Slowed rider is for other water impulses
    const slug = slugOf(item);
    if (slug === "winter-sleet") a.effects = [];
    // Infinite Expanse's effects end when the creature leaves the area, so they're kept as removable effects
    if (slug === "infinite-expanse-of-bluest-heaven") a.areaBound = true;

    analysisCache.set(key, a);
    return a;
}

/** Which @Damage link of the impulse a rolled damage message came from */
export function matchLink(analysis, roll) {
    const sig = rollSignature(roll);
    let best = null;
    let bestScore = 0;
    for (const link of analysis.links) {
        if (link.role === "section") continue;
        let typeScore = 0;
        if (link.types.has("*")) typeScore = 2;
        else if (link.types.size === sig.types.size && [...link.types].every((x) => sig.types.has(x))) typeScore = 4;
        else if ([...link.types].every((x) => sig.types.has(x))) typeScore = 3;
        else if ([...link.types].some((x) => sig.types.has(x))) typeScore = 1;
        if (!typeScore) continue;
        const score = typeScore * 4 + (link.persistent === sig.persistent ? 2 : -3) + (link.hasDice === sig.hasDice ? 1 : 0) + (link.healing === sig.healing ? 0 : -5);
        if (score > bestScore) {
            best = link;
            bestScore = score;
        }
    }
    return best;
}

/** How the main damage works out for this save result; null when the text doesn't say */
function savePlan(analysis, link, degree) {
    if (link.basic) {
        const m = SAVE_MULTIPLIER[degree] ?? 1;
        return { main: m, pers: m };
    }
    const own = analysis.sections[degree];
    if (!own) return null;
    const ownText = stripTags(own);
    const inherit =
        degree === "criticalFailure" && AS_FAILURE.test(ownText)
            ? stripTags(analysis.sections.failure ?? "")
            : degree === "criticalSuccess" && AS_SUCCESS.test(ownText)
              ? stripTags(analysis.sections.success ?? "")
              : null;
    const a = analyzeDamageText(ownText);
    const b = inherit ? analyzeDamageText(inherit) : { main: null, pers: null };
    let main = a.main ?? b.main ?? 0;
    let pers = a.pers ?? b.pers ?? (degree === "failure" || degree === "criticalFailure" ? main : 0);
    if (degree === "criticalSuccess" && a.main === null && !inherit) {
        main = 0;
        pers = a.pers ?? 0;
    }
    return { main, pers };
}

/** Conditions/effects for a degree, merged across the sentences and sections that apply */
function effectsFor(analysis, { kind, degree, saveType, variant }) {
    let links = [];
    let plain = [];
    const pick = (e) =>
        e.kind === kind &&
        e.degrees.includes(degree) &&
        (!e.saveType || !saveType || e.saveType === saveType) &&
        (e.variant == null || e.variant === variant);
    let list = analysis.effects.filter(pick);
    // "As failure, but…" picks up the failure's effects too
    const section = analysis.sections[degree];
    if (kind === "save" && section && degree === "criticalFailure" && AS_FAILURE.test(stripTags(section))) {
        list = [...analysis.effects.filter((e) => e.section && e.degrees.includes("failure")), ...list];
    }
    for (const e of list) {
        links = mergeLinks(links, extractLinks(e.html));
        plain = mergePlain(plain, plainConditions(e.html));
    }
    return { links, plain, text: list.map((e) => stripTags(e.html)).join(" ") };
}

function extrasFor(analysis, { degree, saveType, variant }) {
    return analysis.links.filter(
        (l) =>
            ((l.role === "critFail" && degree === "criticalFailure") ||
                (l.role === "fail" && (degree === "failure" || degree === "criticalFailure")) ||
                (l.role === "section" && l.degree === degree)) &&
            (!l.saveType || !saveType || l.saveType === saveType) &&
            (l.variant == null || l.variant === variant),
    );
}

/** The save the impulse asks for at use time (for auto-rolling NPC saves) */
function primarySave(analysis) {
    const fromDamage = analysis.links.find((l) => l.role === "save" && !l.textualSave);
    if (fromDamage) return analysis.saves.find((s) => s.type === fromDamage.saveType) ?? { type: fromDamage.saveType, basic: fromDamage.basic };
    const real = analysis.saves.filter((s) => !s.textual);
    const types = [...new Set(real.map((s) => s.type))];
    if (types.length === 1) return real[0];
    return null;
}

/* -------------------------------------------- */
/*  Saves and damage for impulses               */
/* -------------------------------------------- */

function savesIn(group, token) {
    const out = [];
    for (const m of groupMessages(group)) {
        const ctx = ctxOf(m);
        const isSkill = ctx?.type === "skill-check" && m.actor && m.actor !== group.actor;
        if ((ctx?.type !== "saving-throw" && !isSkill) || !ctx.outcome) continue;
        if ((ctx.options ?? []).includes(POLLEN_OPTION)) continue;
        const saver = tokenOfCheckMessage(m);
        if (saver?.uuid === token.uuid || m.speaker?.token === token.id) out.push({ message: m, outcome: ctx.outcome, type: saveTypeOf(m), id: m.id, reroll: !!ctx.isReroll });
    }
    // Reyzor's PF2e Target Helper rows
    const row = rthOutcome(rthRows(group)?.[token.id]?.outcome);
    if (row) {
        const statistic = group.flags?.[RTH]?.saves?.roll?.statistic ?? group.flags?.[RTH]?.saves?.roll?.save ?? null;
        out.push({ message: group, outcome: row, type: SAVE_TYPES.includes(statistic) ? statistic : null, id: `rth-${group.id}-${token.id}` });
    }
    // Saves kept on the card itself
    const stored = storedSaves(group)[token.id];
    if (stored?.success) out.push({ message: group, outcome: stored.success, type: SAVE_TYPES.includes(stored.statistic) ? stored.statistic : null, id: `own-${group.id}-${token.id}` });
    // PF2e Toolbelt's Target Helper saves
    const holders = [group, ...groupMessages(group).filter((m) => m !== group && toolbeltData(m))];
    for (const holder of holders) {
        for (const [variantId, variant] of Object.entries(toolbeltData(holder)?.saveVariants ?? {})) {
            const save = variant?.saves?.[token.id];
            if (!save?.success) continue;
            const type = SAVE_TYPES.includes(variant?.statistic) ? variant.statistic : null;
            out.push({ message: holder, outcome: save.success, type, id: `tb-${holder.id}-${variantId}-${token.id}` });
        }
    }
    return out;
}

function damagesIn(group) {
    return groupMessages(group).filter((m) => {
        const ctx = ctxOf(m);
        return ctx?.type === "damage-roll" && !m.rolls?.[0]?.options?.evaluatePersistent && !m.flags?.[MOD]?.display;
    });
}

function wantsEffects(degree) {
    const mode = setting("kinEffects");
    if (mode === "off") return false;
    if (mode === "criticalFailure") return degree === "criticalFailure";
    return true;
}

const busy = new Set();

/**
 * Everything due for one creature of one impulse use: effects of its save, the damage roll paired with its save,
 * extra damage on a failure. Each save message and each damage roll is used once, so repeating impulses
 * (Rain of Rust each turn) pair a new save with a new damage roll.
 */
export async function processImpulseTarget(group, token) {
    const lock = `${group.id}|${token.id}`;
    if (busy.has(lock)) return;
    busy.add(lock);
    try {
        const item = impulseItemOf(group) ?? damagesIn(group).map(impulseItemOf).find(Boolean);
        if (!item) return;
        const analysis = analyzeImpulse(item);
        if (!analysis.saves.length) return;
        const origin = group.actor ?? item.actor ?? null;
        const originToken = group.token ?? tokenOf(origin);
        const saves = savesIn(group, token);
        if (!saves.length) return;

        // A rerolled or adjusted result: take back what the old one did, then process it again
        const ledgerPath = `ledger.${token.id}`;
        const ledger = group.flags?.[MOD]?.ledger?.[token.id];
        if (ledger?.saves) {
            const now = new Map(saves.map((sv) => [sv.id, sv]));
            let from = null;
            let to = null;
            for (const [id, rec] of Object.entries(ledger.saves)) {
                const current = now.get(id);
                if (current && current.outcome !== rec.outcome) [from, to] = [rec.outcome, current.outcome];
                const replacement = !current && saves.find((sv) => sv.reroll && !(sv.id in ledger.saves) && (!rec.type || !sv.type || sv.type === rec.type));
                if (replacement) [from, to] = [rec.outcome, replacement.outcome];
            }
            if (to) {
                // Movement can't be taken back, so it isn't done twice either
                const keys = (ledger.keys ?? []).filter((k) => !k.startsWith("move-"));
                await undoApplied(group, ledgerPath, { ...ledger, keys }, { actor: token.actor, name: token.name, from, to, group });
            }
        }
        const doneBefore = doneKeys(group);
        const before = token.actor ? takeSnapshot(token.actor) : null;

        // 1. Pair the newest unused damage roll with this creature's newest unused save of the right type
        let variant = null;
        if (setting("kinSaveDamage")) {
            const damages = damagesIn(group);
            for (let i = damages.length - 1; i >= 0; i--) {
                const dmg = damages[i];
                const link = matchLink(analysis, dmg.rolls?.[0]);
                if (!link || !["save", "fail", "critFail"].includes(link.role)) continue;
                const dmgKey = `dmg-${dmg.id}-${token.id}`;
                if (isDone(group, dmgKey) || toolbeltApplied(dmg, token)) break;
                const save = [...saves].reverse().find((s) => (!link.saveType || !s.type || s.type === link.saveType) && !isDone(group, `sdmg-${s.id}-${link.role}`));
                if (!save) break;
                await markDone(group, dmgKey);
                await markDone(group, `sdmg-${save.id}-${link.role}`);
                variant = link.variant;
                if (link.role === "save") {
                    await applySaveDamage({ group, dmg, link, analysis, save, token, item });
                } else {
                    // The player rolled a "fails/critically fails" extra: it applies only on that result
                    const qualifies = link.role === "critFail" ? save.outcome === "criticalFailure" : ["failure", "criticalFailure"].includes(save.outcome);
                    if (qualifies && !isDone(group, `xtra-${save.id}-${link.formula}`)) {
                        await markDone(group, `xtra-${save.id}-${link.formula}`);
                        await applyRoll(dmg.rolls[0], token, { message: dmg });
                    }
                    await markToolbeltApplied(dmg, token);
                }
                break;
            }
        }

        // 2. Effects and extra damage for each save (variant impulses wait until their damage shows which variant)
        for (const save of saves) {
            const needsVariant = analysis.variants.length > 0;
            const known = group.flags?.[MOD]?.variant ?? variant ?? (needsVariant ? variantFromDamage(group, analysis) ?? variantFromSave(analysis, save.type) : null);
            if (needsVariant && !known && damageExpected(analysis)) continue;
            const moveKey = `move-${save.id}`;
            if (!isDone(group, moveKey)) {
                await markDone(group, moveKey);
                await Extra.onSaveOutcome({ item, token, outcome: save.outcome, group }).catch((err) => warn(err));
                await Extra.winterSleetRider({ item, token, outcome: save.outcome, kin: origin, kind: "save" }).catch((err) => warn(err));
            }
            const fxKey = `fx-${save.id}`;
            if (!isDone(group, fxKey)) {
                await markDone(group, fxKey);
                if (wantsEffects(save.outcome)) {
                    const { links, plain } = effectsFor(analysis, { kind: "save", degree: save.outcome, saveType: save.type, variant: known });
                    await applyLinksAndConditions({
                        links, plain, token, item, sourceName: item.name, degree: save.outcome, origin, originToken,
                        plainText: setting("kinPlainConditions"), forceEffect: !!analysis.areaBound,
                    });
                }
            }
            if (setting("kinExtraDamage")) {
                for (const extra of extrasFor(analysis, { degree: save.outcome, saveType: save.type, variant: known })) {
                    const key = `xtra-${save.id}-${extra.formula}`;
                    if (isDone(group, key)) continue;
                    await markDone(group, key);
                    if (extra.conditional) {
                        await postNote(t("Chat.ConditionalExtra", { name: esc(item.name), target: esc(token.name), text: esc(extra.text) }), { gmOnly: true });
                        continue;
                    }
                    await rollAndApply(extra.formula, token, {
                        rollData: item.getRollData?.() ?? {},
                        item, origin, originToken,
                        flavor: t("Chat.ExtraFlavor", { name: esc(item.name), target: esc(token.name), result: esc(degreeLabel(save.outcome)) }),
                    });
                }
            }
        }

        // Record what this creature's results applied, in case one of them changes later
        const newKeys = [...doneKeys(group)].filter((k) => !doneBefore.has(k));
        if (before && newKeys.length) {
            const savesNow = Object.fromEntries(saves.map((sv) => [sv.id, { outcome: sv.outcome, type: sv.type }]));
            await recordApplied(group, ledgerPath, token.actor, before, { keys: newKeys, saves: { ...(group.flags?.[MOD]?.ledger?.[token.id]?.saves ?? {}), ...savesNow } });
        }
    } catch (err) {
        warn("Error while applying an impulse", err);
    } finally {
        busy.delete(lock);
    }
}

function damageExpected(analysis) {
    return analysis.links.some((l) => l.role === "save" && l.variant);
}

/** Usurp the Lunar Reins' Slow is its only Fortitude save: the save type alone tells the variant */
function variantFromSave(analysis, saveType) {
    if (!saveType) return null;
    const variants = new Set(analysis.effects.filter((e) => e.variant && e.saveType === saveType).map((e) => e.variant));
    const others = analysis.effects.some((e) => !e.variant && e.saveType === saveType) || analysis.links.some((l) => l.variant && l.saveType === saveType && !variants.has(l.variant));
    return variants.size === 1 && !others ? [...variants][0] : null;
}

function variantFromDamage(group, analysis) {
    for (const dmg of damagesIn(group).reverse()) {
        const link = matchLink(analysis, dmg.rolls?.[0]);
        if (link?.variant) return link.variant;
    }
    return null;
}

async function applySaveDamage({ group, dmg, link, analysis, save, token, item }) {
    const plan = savePlan(analysis, link, save.outcome);
    if (!plan) {
        await postNote(t("Chat.ManualDamage", { name: esc(item.name), target: esc(token.name), result: esc(degreeLabel(save.outcome)) }), { gmOnly: true });
        return;
    }
    const roll = splitAlter(dmg.rolls[0], plan.main, plan.pers);
    if (roll && plan.main === 2 && setting("showDoubledRolls")) {
        await postAppliedRoll(roll, {
            actor: dmg.actor,
            speakerToken: dmg.token,
            flavor: t("Chat.DoubledFlavor", { name: esc(item.name), target: esc(token.name), result: esc(degreeLabel(save.outcome)) }),
            token,
            whisper: dmg.whisper,
        });
    }
    if (roll) await applyRoll(roll, token, { message: dmg, outcome: save.outcome });
    await markToolbeltApplied(dmg, token);
}

/* -- Impulse attacks -- */

async function processImpulseAttackDamage(dmg, group, analysis, item) {
    if (!setting("kinImpulseAttacks")) return;
    const attacks = groupMessages(group).filter((m) => ctxOf(m)?.type === "attack-roll" && ctxOf(m)?.outcome);
    const byTarget = new Map();
    for (const atk of attacks) {
        const uuid = ctxOf(atk).target?.token;
        if (uuid) byTarget.set(uuid, atk);
    }
    for (const [uuid, atk] of byTarget) {
        const token = resolveTokens([uuid])[0];
        if (!token) continue;
        const atkKey = `atk-${atk.id}`;
        const dmgKey = `dmg-${dmg.id}-${token.id}`;
        if (isDone(group, atkKey) || isDone(group, dmgKey) || toolbeltApplied(dmg, token)) continue;
        await markDone(group, atkKey);
        await markDone(group, dmgKey);
        const outcome = ctxOf(atk).outcome;
        const mult = outcome === "criticalSuccess" ? 2 : outcome === "success" ? 1 : 0;
        if (!mult) continue;
        const roll = mult === 1 ? dmg.rolls[0] : dmg.rolls[0].alter(mult, 0);
        if (mult === 2 && setting("showDoubledRolls")) {
            await postAppliedRoll(roll, {
                actor: dmg.actor, speakerToken: dmg.token, token, whisper: dmg.whisper,
                flavor: t("Chat.DoubledFlavor", { name: esc(item.name), target: esc(token.name), result: esc(degreeLabel(outcome)) }),
            });
        }
        await applyRoll(roll, token, { message: dmg, outcome });
        await markToolbeltApplied(dmg, token);
    }
}

async function processImpulseAttackEffects(attack) {
    const item = impulseItemOf(attack);
    if (!item) return;
    const ctx = ctxOf(attack);
    const outcome = ctx?.outcome;
    const token = resolveTokens([ctx?.target?.token])[0];
    if (!token || !wantsEffects(outcome)) return;
    const analysis = analyzeImpulse(item);
    await Extra.winterSleetRider({ item, token, outcome, kin: attack.actor, kind: "attack" }).catch((err) => warn(err));
    const { links, plain } = effectsFor(analysis, { kind: "attack", degree: outcome, saveType: null, variant: null });
    if (!links.length && !plain.length) return;
    const group = groupOf(attack);
    if (isDone(group, `afx-${attack.id}`)) return;
    await markDone(group, `afx-${attack.id}`);
    await applyLinksAndConditions({
        links, plain, token, item, sourceName: item.name, degree: outcome, origin: attack.actor, originToken: attack.token,
        plainText: setting("kinPlainConditions"),
    });
}

/* -- Healing impulses (Ocean's Balm, Fresh Produce…) -- */

async function processImpulseHealing(dmg, group, item) {
    if (!setting("kinHealing")) return;
    let targets = resolveTokens(dmg.flags?.[MOD]?.targets ?? []);
    if (!targets.length) targets = resolveTokens([...(group.flags?.[MOD]?.targets ?? []), ...(group.flags?.[MOD]?.areaTargets ?? [])]);
    if (slugOf(item) === "tree-of-duality") targets = targets.filter((tok) => !isEnemyOf(group.actor ?? item.actor, tok.actor));
    const amount = dmg.rolls?.[0]?.total ?? 0;
    if (!targets.length || !(amount > 0)) return;
    for (const token of targets) {
        const key = `heal-${dmg.id}-${token.id}`;
        if (isDone(group, key) || toolbeltApplied(dmg, token)) continue;
        await markDone(group, key);
        try {
            await token.actor.applyDamage({ damage: -amount, token, item, skipIWR: true, rollOptions: new Set(), shieldBlockRequest: false });
            await markToolbeltApplied(dmg, token);
            await Extra.afterHealing(item, token);
        } catch (err) {
            warn("Could not apply healing", err);
        }
    }
}

/* -- NPC saves -- */

export function impulseDC(kineticist, against) {
    const stat = (against && kineticist?.getStatistic?.(against)) || kineticist?.getStatistic?.("kineticist") || kineticist?.getStatistic?.("impulse");
    const dc = stat?.dc?.value ?? kineticist?.system?.attributes?.classDC?.value;
    return typeof dc === "number" ? dc : null;
}

export async function rollSaveFor(token, { saveType, dc, item, origin, extraRollOptions = [] }) {
    const actor = token?.actor;
    const statistic = actor?.saves?.[saveType];
    if (!statistic || typeof dc !== "number") return null;
    const secret = setting("kinPrivateNpcSaves");
    try {
        return await statistic.roll({
            dc: { value: dc },
            item,
            origin,
            token,
            skipDialog: true,
            extraRollOptions,
            messageMode: secret ? "blind" : "public",
            rollMode: secret ? "blindroll" : "publicroll",
        });
    } catch (err) {
        warn(`Could not roll ${actor.name}'s save`, err);
        return null;
    }
}

async function rollNpcSaves(group, tokens) {
    if (!setting("kinRollNpcSaves")) return;
    const item = impulseItemOf(group);
    if (!item) return;
    const analysis = analyzeImpulse(item);
    const save = primarySave(analysis);
    if (!save) return;
    const origin = group.actor ?? item.actor;
    const dc = impulseDC(origin, save.against);
    for (const token of tokens) {
        const actor = token.actor;
        if (!actor || actor === origin) continue;
        if (isPlayerCreature(actor)) {
            // Players roll their own: General Automations prompts them; without it, ask here
            if (game.modules.get(ENGINE)?.active || isDone(group, `pcsave-${token.id}`)) continue;
            if (savesIn(group, token).length) continue;
            await markDone(group, `pcsave-${token.id}`);
            promptSave(token, { saveType: save.type, dc, item, origin }).catch((err) => warn(err));
            continue;
        }
        if (savesIn(group, token).some((s) => !s.type || s.type === save.type)) continue;
        const key = `npcsave-${token.id}`;
        if (isDone(group, key)) continue;
        await markDone(group, key);
        if (rthAutoRolls(group, token.id, true)) continue; // Reyzor's Target Helper rolls it itself
        if (setting("kinOneSaveCard")) {
            // On the impulse's own card: Target Helper's section for this save if it has one, else its Saves list
            try {
                const secret = setting("kinPrivateNpcSaves");
                const data = await rollSaveQuietly({ token, statistic: save.type, dc, item, origin, secret });
                if (!data) continue;
                const live = game.messages.get(group.id) ?? group;
                const variantId = Object.entries(toolbeltData(live)?.saveVariants ?? {}).find(([, v]) => v?.statistic === save.type)?.[0];
                if (rthRows(live)?.[token.id]) await live.update({ [`flags.${RTH}.saves.targets.${token.id}.outcome`]: data.success });
                else if (variantId) await live.update({ [`flags.${TOOLBELT}.targetHelper.saveVariants.${variantId}.saves.${token.id}`]: data });
                else await live.update({ [`flags.${MOD}.saves.${token.id}`]: { ...data, dc, token: token.uuid } });
            } catch (err) {
                warn(`Could not roll ${actor.name}'s save`, err);
            }
            continue;
        }
        await rollSaveFor(token, { saveType: save.type, dc, item, origin });
    }
}

/* -------------------------------------------- */
/*  Elemental Blast                             */
/* -------------------------------------------- */

function workbenchRollsBlastDamage() {
    return !!otherSetting(WORKBENCH, "autoRollDamageAllow") && !!otherSetting(WORKBENCH, "autoRollDamageForStrike");
}

/** On the attacker's client: roll the blast's damage after a hit or critical hit */
async function autoRollBlastDamage(message, info, { force = false } = {}) {
    if (!setting("kinBlastAutoRoll") && !force) return;
    if (More.chainRunning(message.actor)) return; // Chain Infusion rolls once, after the chain
    const outcome = ctxOf(message)?.outcome;
    if (!["success", "criticalSuccess"].includes(outcome)) return;
    const actor = message.actor;
    const Blast = game.pf2e?.ElementalBlast;
    if (!actor?.isOfType?.("character") || !Blast) return;
    // A shift-click event flips the user's "show damage dialog" setting, so the dialog is skipped either way
    const showDialog = !!game.user.settings?.showDamageDialogs;
    const event = showDialog && typeof MouseEvent === "function" ? new MouseEvent("click", { shiftKey: true }) : null;
    try {
        await new Blast(actor).damage({
            element: info.element,
            damageType: info.damageType,
            melee: info.melee,
            actionCost: info.actionCost,
            checkContext: ctxOf(message),
            outcome,
            event,
        });
    } catch (err) {
        warn("Could not roll Elemental Blast damage", err);
    }
}

/** On the GM's client: apply a blast's damage to its target (a critical is already doubled in the roll) */
async function applyBlastDamage(message) {
    if (!setting("kinBlastApply")) return;
    const ctx = ctxOf(message);
    if (!["success", "criticalSuccess"].includes(ctx?.outcome)) return;
    const token = resolveTokens([ctx.target?.token])[0];
    if (!token) return;
    const key = `blast-${token.id}`;
    if (isDone(message, key) || toolbeltApplied(message, token)) return;
    await markDone(message, key);
    // Chain Infusion: one roll for every creature the chain hit
    if (await More.applyChainDamage(message)) {
        await markToolbeltApplied(message, token);
        return;
    }
    // Two-Element Infusion: half the damage is each element's type
    const two = message.flags?.[MOD]?.twoElement;
    const roll = two ? More.twoElementRoll(message.rolls[0], two) : message.rolls[0];
    const before = token.actor ? takeSnapshot(token.actor) : null;
    await applyRoll(roll, token, { message });
    if (before && message.actor) await recordApplied(message.actor, `blastLedger.${token.id}`, token.actor, before, { outcome: ctx.outcome });
    await markToolbeltApplied(message, token);
}

/** GM: a blast's attack was rerolled or adjusted — take back what the earlier result did to its target */
async function undoBlast(message, { to } = {}) {
    const ctx = ctxOf(message);
    const token = resolveTokens([ctx?.target?.token])[0];
    const attacker = message.actor;
    const entry = token && attacker?.flags?.[MOD]?.blastLedger?.[token.id];
    if (!entry) return false;
    await undoApplied(attacker, `blastLedger.${token.id}`, entry, { actor: token.actor, name: token.name, from: entry.outcome, to: to ?? ctx.outcome });
    return true;
}

/** GM: the GM changed a blast attack's result — take back the old one and apply the new one */
async function redoAdjustedBlast(message, info) {
    await undoBlast(message);
    const outcome = ctxOf(message)?.outcome;
    if (outcome === "criticalSuccess") await applyCriticalBlast(message, info, { key: `critblast-${Date.now()}` });
    if (["success", "criticalSuccess"].includes(outcome)) await autoRollBlastDamage(message, info, { force: true });
}

/** Earth, wood and air critical blast junctions (fire, metal and water are already in the damage roll) */
async function applyCriticalBlast(message, info, { key = "critblast" } = {}) {
    if (!setting("kinCriticalBlast")) return;
    const ctx = ctxOf(message);
    if (ctx?.outcome !== "criticalSuccess") return;
    const actor = message.actor;
    if (!actor?.rollOptions?.all?.[`junction:${info.element}:critical`]) return;
    const token = resolveTokens([ctx.target?.token])[0];
    if (!token?.actor || isDone(message, key)) return;
    await markDone(message, key);
    const before = takeSnapshot(token.actor);
    try {
        await critBlastEffects(message, info, token, ctx, actor);
    } finally {
        if (message.actor) await recordApplied(message.actor, `blastLedger.${token.id}`, token.actor, before, { outcome: ctx.outcome });
    }
}

async function critBlastEffects(message, info, token, ctx, actor) {
    const name = esc(token.name);
    switch (info.element) {
        case "earth": {
            const airborne = (token.elevation ?? 0) > 0;
            if (airborne) {
                await postNote(t("Chat.CritEarthAir", { target: name }), { actor });
            } else {
                await setConditionAtLeast(token.actor, "prone");
                await postNote(t("Chat.CritEarth", { target: name }), { actor });
            }
            break;
        }
        case "wood":
            await setConditionAtLeast(token.actor, "immobilized");
            await postNote(t("Chat.CritWood", { target: name }), { actor });
            break;
        case "air":
            await postNote(t("Chat.CritAir", { target: name }), { actor });
            break;
    }
    await Extra.critBlastMovement(message, info.element).catch((err) => warn(err));
}

/* -------------------------------------------- */
/*  Impulse junctions                           */
/* -------------------------------------------- */

/** On the user's client, when they use a 2-action impulse (or a 2-action Elemental Blast) */
async function impulseJunction(actor, { elements, actionCost, item = null, token = null, card = null }) {
    if (!setting("kinImpulseJunction") || !actor || (actionCost ?? 0) < 2) return;
    const options = actor.rollOptions?.all ?? {};
    const junctions = elements.filter((el) => options[`junction:${el}:impulse`]);
    if (!junctions.length) return;
    const round = roundKey();
    if (round && actor.getFlag(MOD, "junctionRound") === round) return;
    const pick =
        junctions.length === 1
            ? junctions[0]
            : await choose({
                  title: t("Dialog.JunctionTitle"),
                  content: t("Dialog.JunctionPick"),
                  options: junctions.map((el) => ({ label: game.i18n.localize(CONFIG.PF2E?.elementTraits?.[el] ?? el) || el, value: el })),
              });
    if (!pick) return;
    if (round) await actor.setFlag(MOD, "junctionRound", round);
    token ??= tokenOf(actor);
    switch (pick) {
        case "earth":
            await addEffectFromUuid(actor, UUID.earthJunction, { item, token });
            break;
        case "wood":
            await addEffectFromUuid(actor, UUID.woodJunction, { item, token });
            break;
        case "metal": {
            const type = await choose({
                title: t("Dialog.MetalTitle"),
                content: t("Dialog.MetalPick"),
                options: METAL_TYPES.map((dt) => ({ label: game.i18n.localize(CONFIG.PF2E?.damageTypes?.[dt] ?? dt) || dt, value: dt })),
            });
            if (type) await addMetalJunction(actor, token, type, item);
            break;
        }
        case "air":
            await postNote(t("Chat.JunctionAir", { name: esc(actor.name) }), { actor });
            break;
        case "water":
            if (setting("kinMovement") && card) await Extra.waterJunction(actor, card);
            else await postNote(t("Chat.JunctionWater", { name: esc(actor.name) }), { actor });
            break;
        // fire: the system already raises the impulse's fire damage dice
    }
}

async function addMetalJunction(actor, token, type, item) {
    const old = actor.itemTypes?.effect?.filter((e) => e.flags?.[MOD]?.metalJunction) ?? [];
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const label = game.i18n.localize(CONFIG.PF2E?.damageTypes?.[type] ?? type) || type;
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("Effect.MetalJunction", { type: label }),
            img: "icons/magic/defensive/armor-shield-barrier-steel.webp",
            system: {
                slug: `${MOD}-metal-junction`,
                description: { value: `<p>${t("Effect.MetalJunctionText", { type: esc(label) })}</p>` },
                duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
                tokenIcon: { show: true },
                rules: [],
                context: {
                    origin: { actor: actor.uuid, token: token?.uuid ?? null, item: item?.uuid ?? null, spellcasting: null, rollOptions: [] },
                    target: { actor: actor.uuid, token: token?.uuid ?? null },
                    roll: null,
                },
            },
            flags: { [MOD]: { metalJunction: { type } } },
        },
    ]);
}

/** GM: a creature hit the kineticist with an unarmed attack or a non-reach melee weapon while the metal junction is up */
async function metalRetaliation(message) {
    if (!setting("kinImpulseJunction")) return;
    const ctx = ctxOf(message);
    if (ctx?.type !== "damage-roll" || ctx.sourceType !== "attack") return;
    if (!["success", "criticalSuccess"].includes(ctx.outcome)) return;
    const target = resolveTokens([ctx.target?.token ?? message.flags?.pf2e?.target?.token])[0];
    const defender = target?.actor;
    const effect = defender?.itemTypes?.effect?.find((e) => e.flags?.[MOD]?.metalJunction);
    if (!effect) return;
    const weapon = message.item;
    const attacker = message.actor;
    const attackerToken = message.token ?? tokenOf(attacker);
    if (!weapon || !attacker || !attackerToken || attacker === defender) return;
    const traits = traitsOf(weapon);
    const unarmed = traits.includes("unarmed") || weapon.category === "unarmed";
    const melee = weapon.isMelee ?? !weapon.isRanged;
    const reach = traits.some((tr) => tr === "reach" || tr.startsWith("reach-"));
    if (!(unarmed || (melee && !reach))) return;
    if (isDone(message, "metal")) return;
    await markDone(message, "metal");
    const type = effect.flags[MOD].metalJunction.type;
    const amount = Math.max(1, Math.floor((defender.level ?? 1) / 2));
    await rollAndApply(`${amount}[${type}]`, attackerToken, {
        origin: defender,
        originToken: target,
        flavor: t("Chat.MetalFlavor", { name: esc(defender.name), target: esc(attackerToken.name) }),
    });
}

/* -------------------------------------------- */
/*  Kinetic aura, overflow and stances          */
/* -------------------------------------------- */

export function auraEffects(actor) {
    return (actor?.itemTypes?.effect ?? []).filter((e) => slugOf(e) === AURA_SLUG || e.sourceId === UUID.kineticAura);
}

export function auraActive(actor) {
    return !!actor?.rollOptions?.all?.["self:effect:kinetic-aura"] || auraEffects(actor).length > 0;
}

/**
 * Remove the kinetic aura. With `ids`, only those aura effects (the ones active when the overflow impulse was
 * used), so an aura reactivated since then with Channel Elements survives.
 */
export async function removeAura(actor, { ids = null, reason = null } = {}) {
    const old = auraEffects(actor).filter((e) => !ids || ids.includes(e.id));
    if (actor?.getFlag?.(MOD, "overflowPending")) {
        try {
            await actor.unsetFlag(MOD, "overflowPending");
        } catch {
            /* ignore */
        }
    }
    if (!old.length) return 0;
    try {
        await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    } catch (err) {
        warn("Could not remove the kinetic aura", err);
        return 0;
    }
    if (reason) await postNote(reason, { actor });
    return old.length;
}

/** Names of the stance effects that the actor's stance impulses create */
function stanceEffectNames(actor) {
    const names = new Set();
    for (const feat of actor?.itemTypes?.feat ?? []) {
        const traits = traitsOf(feat);
        if (!traits.includes("impulse") || !traits.includes("stance")) continue;
        const name = feat.system?.selfEffect?.name;
        if (name) names.add(name.toLowerCase());
        names.add(`stance: ${feat.name}`.toLowerCase());
        const slug = slugOf(feat);
        if (slug) names.add(`slug:stance-${slug}`);
    }
    return names;
}

/** GM: when the aura goes away, stance impulses end with it */
export async function onAuraRemoved(item) {
    if (!setting("kinStancesEnd") || !isActiveGM()) return;
    if (!(slugOf(item) === AURA_SLUG || item?.sourceId === UUID.kineticAura)) return;
    const actor = item.actor;
    if (!actor || auraEffects(actor).some((e) => e.id !== item.id)) return;
    const names = stanceEffectNames(actor);
    const stances = (actor.itemTypes?.effect ?? []).filter(
        (e) => names.has(String(e.name).toLowerCase()) || names.has(`slug:${slugOf(e)}`),
    );
    if (!stances.length) return;
    try {
        await actor.deleteEmbeddedDocuments("Item", stances.map((e) => e.id));
        await postNote(t("Chat.StancesEnded", { name: esc(actor.name), list: stances.map((s) => esc(s.name)).join(", ") }), { actor });
    } catch (err) {
        warn("Could not end stance impulses", err);
    }
}

/** GM: knocked out → the aura deactivates */
export async function onConditionAdded(item) {
    if (!setting("kinAuraKnockedOut") || !isActiveGM()) return;
    if (item?.type !== "condition" || !["unconscious", "dying"].includes(item.slug)) return;
    const actor = item.actor;
    if (!auraEffects(actor).length) return;
    await removeAura(actor, { reason: t("Chat.AuraKnockedOut", { name: esc(actor.name) }) });
}

/** User's client: an impulse was used. Overflow bookkeeping and "is the aura on?" warnings */
async function onImpulseUsedByMe(message, item) {
    const actor = message.actor ?? item.actor;
    if (!actor) return;
    const pending = actor.getFlag(MOD, "overflowPending");
    if (pending && pending.message !== message.id) {
        // A new impulse means the earlier overflow impulse is done: its aura goes first
        const removed = await removeAura(actor, { ids: pending.auras ?? null, reason: t("Chat.Overflow", { name: esc(actor.name), impulse: esc(pending.name ?? "") }) });
        if (setting("kinAuraWarnings") && removed) {
            ui.notifications?.warn(t("Notify.AuraOverflowed", { name: actor.name, impulse: item.name, overflow: pending.name ?? "" }));
        }
    } else if (setting("kinAuraWarnings") && !auraActive(actor)) {
        ui.notifications?.warn(t("Notify.NoAura", { name: actor.name, impulse: item.name }));
    }

    if (traitsOf(item).includes("overflow") && setting("kinOverflow") !== "off") {
        const round = roundKey();
        if (round && actor.getFlag(MOD, "overflowRound") === round) {
            ui.notifications?.warn(t("Notify.SecondOverflow", { name: actor.name }));
            await postNote(t("Chat.SecondOverflow", { name: esc(actor.name), impulse: esc(item.name) }), { actor });
        }
        if (round) await actor.setFlag(MOD, "overflowRound", round);
        if (setting("kinOverflow") === "immediate") {
            await removeAura(actor, { reason: t("Chat.Overflow", { name: esc(actor.name), impulse: esc(item.name) }) });
        } else {
            await actor.setFlag(MOD, "overflowPending", { item: item.uuid, name: item.name, auras: auraEffects(actor).map((e) => e.id), message: message.id });
        }
    }
}

/** GM: deferred overflow — the aura goes away once the overflow impulse is done (next action or end of turn) */
async function settleOverflow(message) {
    if (setting("kinOverflow") !== "deferred") return;
    const actor = message.actor;
    const pending = actor?.getFlag?.(MOD, "overflowPending");
    if (!pending || message.id === pending.message) return;
    const ctx = ctxOf(message);
    if (["saving-throw", "damage-roll", "flat-check"].includes(ctx?.type)) return;
    if (itemUuidOf(message) === pending.item) return;
    const isAction = !ctx ? !!message.item : ["self-effect", "attack-roll", "skill-check", "spell-cast", "check"].includes(ctx.type);
    if (!isAction) return;
    await removeAura(actor, { ids: pending.auras ?? null, reason: t("Chat.Overflow", { name: esc(actor.name), impulse: esc(pending.name ?? "") }) });
}

export async function onEndTurn(combatant) {
    if (!isActiveGM()) return;
    const actor = combatant?.actor;
    await More.onEndTurnSustained(actor).catch((err) => warn(err));
    await More.onEndTurnInfusions(actor).catch((err) => warn(err));
    await More.onEndTurnDrowning(combatant).catch((err) => warn(err));
    const pending = actor?.getFlag?.(MOD, "overflowPending");
    if (pending && setting("kinOverflow") === "deferred") {
        await removeAura(actor, { ids: pending.auras ?? null, reason: t("Chat.Overflow", { name: esc(actor.name), impulse: esc(pending.name ?? "") }) });
    }
    await auraStances(combatant, "end");
}

export async function onStartTurn(combatant) {
    if (!isActiveGM()) return;
    await auraStances(combatant, "start");
    await Extra.startOfTurnExtras(combatant).catch((err) => warn(err));
    await More.onStartTurnPrompt(combatant?.actor).catch((err) => warn(err));
}

/** libWrapper: Elemental Blast after an overflow impulse this turn — the aura is gone first */
/* -------------------------------------------- */
/*  Weapon Infusion                             */
/* -------------------------------------------- */

const WEAPON_INFUSION_EFFECT = "zezKegTvOArcDQ0x";
const INFUSION_SHAPES = {
    melee: ["agile", "backswing", "forceful", "reach", "sweep"],
    ranged: ["volley-30", "propulsive", "thrown"],
};
let infusing = false;

export function weaponInfusionEffect(actor) {
    return (actor?.itemTypes?.effect ?? []).find(
        (e) => !e.isExpired && (slugOf(e) === "effect-weapon-infusion" || (e.sourceId ?? "").endsWith(WEAPON_INFUSION_EFFECT)),
    ) ?? null;
}

/** Ask for the weapon shape and damage type; resolves to { shape, damageType } or null if cancelled */
async function askWeaponInfusion(blast, { element, damageType, melee }) {
    const actor = blast.actor;
    const kind = melee ? "melee" : "ranged";
    const last = actor.getFlag?.(MOD, "weaponInfusion") ?? {};
    const config = (blast.configs ?? []).find((c) => c.element === element);
    const types = [...new Set([...(config?.damageTypes ?? []).map((d) => d.value), "bludgeoning", "piercing", "slashing"])];
    const shapes = INFUSION_SHAPES[kind];
    const shapeLabel = (shape) => t(`Infusion.Shape.${shape}`);
    const typeLabel = (type) => game.i18n.localize(CONFIG.PF2E?.damageTypes?.[type] ?? type);
    const pickedShape = shapes.includes(last[kind]) ? last[kind] : shapes[0];
    const pickedType = types.includes(damageType) ? damageType : types[0];
    const content = `<p>${t(melee ? "Infusion.MeleeIntro" : "Infusion.RangedIntro")}</p>
        <div class="pnca-infusion">${shapes.map((shape) => `<label><input type="radio" name="shape" value="${shape}" ${shape === pickedShape ? "checked" : ""}> ${esc(shapeLabel(shape))}</label>`).join("")}</div>
        <div class="form-group"><label>${t("Infusion.DamageType")}</label><select name="damageType">${types.map((type) => `<option value="${type}" ${type === pickedType ? "selected" : ""}>${esc(typeLabel(type))}</option>`).join("")}</select></div>`;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const result = await DialogV2.wait({
        window: { title: t("Infusion.Title"), icon: "fa-solid fa-khanda" },
        content,
        buttons: [
            {
                action: "ok", label: t("Infusion.Blast"), icon: "fa-solid fa-burst", default: true,
                callback: (_event, button) => ({ shape: button.form?.elements?.shape?.value ?? pickedShape, damageType: button.form?.elements?.damageType?.value ?? pickedType }),
            },
            { action: "cancel", label: t("Infusion.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: true,
    }).catch(() => null);
    if (!result || !shapes.includes(result.shape) || !types.includes(result.damageType)) return null;
    await actor.setFlag?.(MOD, "weaponInfusion", { ...last, [kind]: result.shape }).catch(() => null);
    return result;
}

/**
 * The blast after Weapon Infusion: pick the weapon shape (the feat's own sheet toggle is set to it) and damage type,
 * then make the attack with a fresh blast so the new range and traits apply. Returns undefined when not infused.
 */
async function infusedBlastAttack(blast, params) {
    const actor = blast.actor;
    if (infusing || !setting("kinWeaponInfusion") || !weaponInfusionEffect(actor)) return undefined;
    const feat = (actor.itemTypes?.feat ?? []).find((f) => slugOf(f) === "weapon-infusion");
    const melee = params?.melee ?? true;
    const choice = await askWeaponInfusion(blast, { element: params?.element, damageType: params?.damageType, melee });
    if (!choice) return null; // cancelled: no blast
    try {
        await actor.toggleRollOption("elemental-blast", `weapon-infusion:${melee ? "melee" : "ranged"}`, feat?.id ?? null, true, choice.shape);
    } catch (err) {
        warn("Could not set the weapon shape", err);
    }
    await actor.setFlag(MOD, "infusionPending", { at: Date.now() }).catch(() => null);
    infusing = true;
    try {
        const fresh = new game.pf2e.ElementalBlast(actor);
        // Keep a changed action cost (Channel Elements' free 1-action blast)
        if (fresh.actionCost !== blast.actionCost) Object.defineProperty(fresh, "actionCost", { value: blast.actionCost, configurable: true });
        const roll = await fresh.attack({ ...params, damageType: choice.damageType });
        // A miss uses it up now; a hit when its damage is rolled
        if (!roll || (typeof roll.degreeOfSuccess === "number" && roll.degreeOfSuccess < 2)) await endWeaponInfusion(actor);
        return roll;
    } finally {
        infusing = false;
    }
}

/** Weapon Infusion only shapes the next blast: it ends once that blast is done */
export async function endWeaponInfusion(actor) {
    if (!actor?.getFlag?.(MOD, "infusionPending")) return;
    await actor.unsetFlag(MOD, "infusionPending").catch(() => null);
    const effect = weaponInfusionEffect(actor);
    if (effect) await effect.delete().catch((err) => warn("Could not end Weapon Infusion", err));
}

export function wrapBlastAttack() {
    const target = "game.pf2e.ElementalBlast.prototype.attack";
    const wrapper = async function (wrapped, ...args) {
        try {
            if (args[0]?.element === "air") {
                const target = game.user.targets?.first?.()?.document ?? null;
                await More.prepareDesertWind(this.actor, { system: { traits: { value: ["air"] } } }, target ? [target] : []);
            }
            const more = await More.infusedBlast(this, args[0]);
            if (more !== undefined) return more;
        } catch (err) {
            warn("Chain or Two-Element Infusion failed; making a normal blast", err);
        }
        try {
            const infused = await infusedBlastAttack(this, args[0]);
            if (infused !== undefined) return infused;
        } catch (err) {
            warn("Weapon Infusion failed; making a normal blast", err);
        }
        try {
            const actor = this.actor;
            const pending = actor?.getFlag?.(MOD, "overflowPending");
            if (pending && setting("enabled") && setting("kinOverflow") === "deferred") {
                const removed = await removeAura(actor, { ids: pending.auras ?? null, reason: t("Chat.Overflow", { name: esc(actor.name), impulse: esc(pending.name ?? "") }) });
                if (removed) {
                    ui.notifications?.warn(t("Notify.AuraOverflowed", { name: actor.name, impulse: "Elemental Blast", overflow: pending.name ?? "" }));
                    return null;
                }
            }
        } catch (err) {
            warn("Overflow check failed", err);
        }
        return wrapped(...args);
    };
    // Two-Element Infusion's damage: the best die and both elements' traits
    const damageTarget = "game.pf2e.ElementalBlast.prototype.damage";
    const damageWrapper = function (wrapped, ...args) {
        try {
            More.prepareTwoElementDamage(this, args[0]);
        } catch (err) {
            warn("Two-Element Infusion damage", err);
        }
        return wrapped(...args);
    };
    if (globalThis.libWrapper) {
        libWrapper.register(MOD, target, wrapper, "MIXED");
        libWrapper.register(MOD, damageTarget, damageWrapper, "WRAPPER");
    } else if (game.pf2e?.ElementalBlast) {
        const proto = game.pf2e.ElementalBlast.prototype;
        const original = proto.attack;
        proto.attack = function (...args) {
            return wrapper.call(this, original.bind(this), ...args);
        };
        const originalDamage = proto.damage;
        proto.damage = function (...args) {
            return damageWrapper.call(this, originalDamage.bind(this), ...args);
        };
    }
}

/* -- Aura stances: Thermal Nimbus, Crowned in Tempest's Fury, Drifting Pollen -- */

export function stanceEffect(actor, slug) {
    return (actor?.itemTypes?.effect ?? []).find((e) => slugOf(e) === slug) ?? null;
}

export function kineticistsOnScene() {
    const out = [];
    for (const tok of canvas?.scene?.tokens ?? []) {
        const actor = tok.actor;
        if (!actor?.isOfType?.("character") || !auraActive(actor)) continue;
        out.push({ actor, token: tok, radius: Number(actor.flags?.system?.kineticist?.auraRadius) || 10 });
    }
    return out;
}

function auraTargetAllowed(kineticist, actor) {
    if (setting("kinStanceTargets") === "all") return true;
    return isEnemyOf(kineticist, actor);
}

async function auraStances(combatant, when) {
    if (!setting("kinAuraStances")) return;
    const actor = combatant?.actor;
    const token = combatant?.token ?? tokenOf(actor);
    if (!actor || !token) return;
    for (const k of kineticistsOnScene()) {
        if (k.actor === actor) continue;
        if (!auraTargetAllowed(k.actor, actor)) continue;
        if (distanceBetween(k.token, token) > k.radius) continue;
        if (when === "start") {
            const nimbus = stanceEffect(k.actor, "stance-thermal-nimbus");
            if (nimbus) {
                const amount = Math.floor((k.actor.level ?? 0) / 2);
                const type = k.actor.flags?.system?.kineticist?.thermalNimbus || nimbus.flags?.system?.rulesSelections?.thermalNimbus || "fire";
                if (amount > 0) {
                    await rollAndApply(`${amount}[${type}]`, token, {
                        origin: k.actor, originToken: k.token, item: nimbus,
                        flavor: t("Chat.AuraFlavor", { name: esc(nimbus.name), target: esc(token.name) }),
                    });
                }
            }
        } else {
            const crown = stanceEffect(k.actor, "stance-crowned-in-tempests-fury");
            if (crown) {
                await rollAndApply("2d12[electricity]", token, {
                    origin: k.actor, originToken: k.token, item: crown,
                    flavor: t("Chat.AuraFlavor", { name: esc(crown.name), target: esc(token.name) }),
                });
            }
            const pollen = stanceEffect(k.actor, "stance-drifting-pollen");
            if (pollen) await driftingPollen(k, token);
        }
    }
}

export async function driftingPollen(k, token) {
    const actor = token.actor;
    if (actor.itemTypes?.effect?.some((e) => e.flags?.[MOD]?.pollen)) return; // already affected
    const round = roundKey();
    const key = `pollen.${token.id}`;
    if (round && k.actor.getFlag(MOD, key) === round) return;
    if (round) await k.actor.setFlag(MOD, key, round);
    const feat = (k.actor.itemTypes?.feat ?? []).find((f) => slugOf(f) === "drifting-pollen");
    const dc = impulseDC(k.actor, "kineticist");
    const save = { saveType: "fortitude", dc, item: feat, origin: k.actor, extraRollOptions: [POLLEN_OPTION] };
    const afflict = async (outcome) => {
        if (outcome === "failure" || outcome === "criticalFailure") await applyPollen(token, outcome === "criticalFailure" ? 2 : 1, k);
    };
    if (isPlayerCreature(actor)) {
        // The player rolls it themselves; the result is applied when they do
        promptSave(token, save).then((degree) => afflict(typeof degree === "number" ? DEGREES[degree] : null)).catch((err) => warn(err));
        return;
    }
    const roll = await rollSaveFor(token, save);
    const degree = typeof roll?.degreeOfSuccess === "number" ? DEGREES[roll.degreeOfSuccess] : roll?.options?.degreeOfSuccess;
    await afflict(typeof degree === "string" ? degree : null);
}

export async function applyPollen(token, value, k) {
    const actor = token.actor;
    await setConditionAtLeast(actor, "sickened", value);
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("Effect.Pollen"),
            img: "icons/magic/nature/leaf-glow-maple-orange.webp",
            system: {
                slug: `${MOD}-drifting-pollen`,
                description: { value: `<p>${t("Effect.PollenText")}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: false },
                rules: [{ key: "GrantItem", uuid: UUID.dazzled, onDeleteActions: { grantee: "cascade" } }],
                context: {
                    origin: { actor: k.actor.uuid, token: k.token?.uuid ?? null, item: null, spellcasting: null, rollOptions: [] },
                    target: { actor: actor.uuid, token: token.uuid },
                    roll: null,
                },
            },
            flags: { [MOD]: { pollen: true } },
        },
    ]);
}

/** GM: Drifting Pollen's dazzled lasts until the creature is no longer sickened */
export async function onConditionRemoved(item) {
    if (!isActiveGM() || item?.type !== "condition" || item.slug !== "sickened") return;
    const actor = item.actor;
    const effects = (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.pollen);
    if (effects.length) {
        try {
            await actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id));
        } catch (err) {
            warn("Could not end Drifting Pollen", err);
        }
    }
}

/* -------------------------------------------- */
/*  Areas: who's inside an impulse's template   */
/* -------------------------------------------- */

function tokensInRegion(region, exclude) {
    const found = new Map();
    try {
        for (const tok of region.tokens ?? []) if (tok?.actor) found.set(tok.uuid, tok);
    } catch {
        /* older API */
    }
    if (!found.size) {
        const scene = region.parent ?? canvas?.scene;
        const size = canvas?.grid?.size ?? scene?.grid?.size ?? 100;
        for (const tok of scene?.tokens ?? []) {
            if (!tok?.actor || tok.hidden) continue;
            const center = tok.object?.center ?? { x: tok.x + ((tok.width ?? 1) * size) / 2, y: tok.y + ((tok.height ?? 1) * size) / 2 };
            const elevation = tok.elevation ?? 0;
            let inside = false;
            try {
                inside = region.testPoint({ x: center.x, y: center.y, elevation }, elevation);
            } catch {
                try {
                    inside = !!region.object?.testPoint?.({ x: center.x, y: center.y, elevation }, elevation);
                } catch {
                    inside = false;
                }
            }
            if (inside) found.set(tok.uuid, tok);
        }
    }
    return [...found.values()].filter((tok) => tok.actor !== exclude);
}

export async function onRegionCreated(region) {
    if (!setting("kinAreaTargets") || !isActiveGM()) return;
    const messageId = region?.flags?.pf2e?.messageId;
    const message = messageId ? game.messages.get(messageId) : null;
    if (!message || !isImpulse(message.item)) return;
    const group = groupOf(message);
    // Let the region settle on the canvas before testing which tokens it covers
    await new Promise((resolve) => setTimeout(resolve, 300));
    await Extra.tagRegion(region, group, message.item).catch((err) => warn(err));
    const tokens = tokensInRegion(region, group.actor);
    if (!tokens.length) return;
    const existing = group.flags?.[MOD]?.areaTargets ?? [];
    const uuids = [...new Set([...existing, ...tokens.map((tok) => tok.uuid)])];
    try {
        await group.update({ [`flags.${MOD}.areaTargets`]: uuids });
    } catch (err) {
        warn("Could not record the area's creatures", err);
    }
    await rollNpcSaves(group, tokens);
    for (const tok of tokens) await processImpulseTarget(group, tok);
}

/* -------------------------------------------- */
/*  Hook entry points                           */
/* -------------------------------------------- */

const recordedKinds = (message) => isImpulse(message.item) || !!blastRollOf(message) || isBlastDamage(message);

/** User's client, before a message is created: remember what they target */
export function onPreCreate(message, userId) {
    if (userId !== game.user.id) return;
    try {
        if (ctxOf(message)?.type === "attack-roll") More.onAttackPreCreate(message);
        if (isBlastDamage(message)) More.onTwoElementDamagePreCreate(message);
    } catch (err) {
        warn("Stance or infusion check", err);
    }
    if (pendingTargets.list) {
        message.updateSource({ [`flags.${MOD}.targets`]: pendingTargets.list });
        if (pendingTargets.extra) message.updateSource({ [`flags.${MOD}`]: { ...(message.flags?.[MOD] ?? {}), ...pendingTargets.extra } });
        return;
    }
    if (!recordedKinds(message)) return;
    if (message.flags?.[MOD]?.targets) return;
    // An impulse whose area is about to be placed: the area picks the creatures, not what was targeted before
    if (isUseCard(message) && placesAreaFirst(message.item)) return;
    const targets = [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean);
    if (targets.length) message.updateSource({ [`flags.${MOD}.targets`]: targets });
    if (blastRollOf(message)) Extra.tagLightningRod(message);
}

/** User's client, after their own message is created */
export async function onCreateMine(message) {
    if (isBlastDamage(message) && message.actor?.getFlag?.(MOD, "infusionPending")) await endWeaponInfusion(message.actor).catch((err) => warn(err));
    await More.onOtherAction(message).catch((err) => warn(err));
    if (isInfusionCard(message)) await More.onInfusionUsed(message, message.item).catch((err) => warn(err));
    const blast = blastAttackInfo(message);
    if (blast) {
        await autoRollBlastDamage(message, blast).catch((err) => warn(err));
        // A reroll isn't another use of the impulse
        if (ctxOf(message)?.isReroll) return;
        await Extra.lightningRodMine(message).catch((err) => warn(err));
        await impulseJunction(message.actor, { elements: [blast.element], actionCost: blast.actionCost, token: message.token }).catch((err) => warn(err));
        return;
    }
    if (slugOf(message.item) === "channel-elements" && message._pncaSelfEffect) {
        await Extra.channelElementsFreeAction(message.actor ?? message.item.actor).catch((err) => warn(err));
        return;
    }
    if (isUseCard(message)) {
        const item = message.item;
        await onImpulseUsedByMe(message, item).catch((err) => warn(err));
        const elements = traitsOf(item).filter((tr) => ELEMENTS.includes(tr));
        const cost = Number(item.system?.actions?.value) || (item.actionCost?.value ?? 0);
        await impulseJunction(message.actor ?? item.actor, { elements, actionCost: cost, item, token: message.token, card: message }).catch((err) => warn(err));
        await Extra.onUseCardMine(message, item).catch((err) => warn(err));
        await Extra.selfMovementOnUse(message, item).catch((err) => warn(err));
        return;
    }
    const item = impulseItemOf(message);
    if (item && ctxOf(message)?.type === "attack-roll") await Extra.onImpulseAttackMine(message, item).catch((err) => warn(err));
}

/** Active GM's client, for every created message */
export async function onCreateGM(message) {
    try {
        if (message.flags?.[MOD]?.display) return;
        await settleOverflow(message);
        await metalRetaliation(message);
        await Extra.seaGlassTrigger(message).catch((err) => warn(err));

        const blast = blastAttackInfo(message);
        if (blast) {
            const ctx = ctxOf(message);
            const target = resolveTokens([ctx?.target?.token])[0];
            // A rerolled blast replaces the earlier one; a new blast starts a new record
            if (ctx?.isReroll) await undoBlast(message);
            else if (target && message.actor?.flags?.[MOD]?.blastLedger?.[target.id]) {
                await message.actor.update({ [`flags.${MOD}.blastLedger.${target.id}`]: null }).catch(() => null);
            }
            await applyCriticalBlast(message, blast);
            // Two-Element Infusion: the other element's critical blast too
            const two = message.actor?.getFlag?.(MOD, "twoElementBlast");
            if (two && two.primary === blast.element && two.secondary !== blast.element) {
                await applyCriticalBlast(message, { ...blast, element: two.secondary }, { key: "critblast2" });
            }
            await Extra.lightningRodGM(message).catch((err) => warn(err));
            await Extra.winterSleetRider({ item: blast.element, token: target, outcome: ctxOf(message)?.outcome, kin: message.actor, kind: "blast" }).catch((err) => warn(err));
            return;
        }
        if (ctxOf(message)?.type === "damage-roll") await Extra.carapaceCritCheck(message).catch((err) => warn(err));
        if (isBlastDamage(message)) {
            await applyBlastDamage(message);
            return;
        }

        const ctx = ctxOf(message);
        if (isUseCard(message)) {
            if (awaitingArea(message)) return; // saves and effects wait for the area (onUpdateGM)
            await rollNpcSaves(message, targetsFor(message, message));
            await Extra.applyUseEffects(message, message.item).catch((err) => warn(err));
            return;
        }
        const item = impulseItemOf(message);
        if (!item || !ctx) return;
        const group = groupOf(message);
        switch (ctx.type) {
            case "skill-check":
            case "saving-throw": {
                if (!setting("kinSaves") || (ctx.options ?? []).includes(POLLEN_OPTION) || (ctx.options ?? []).includes(`${MOD}:ice`)) break;
                if (ctx.type === "skill-check" && message.actor === (group.actor ?? item.actor)) break;
                const token = tokenOfCheckMessage(message);
                if (slugOf(item) === "drifting-pollen") {
                    // Rolled by hand from the card: same handling as the automatic end-of-turn save
                    const k = { actor: group.actor ?? item.actor, token: group.token ?? tokenOf(group.actor ?? item.actor) };
                    if (token && k.actor && ["failure", "criticalFailure"].includes(ctx.outcome) && !isDone(group, `pollen-${message.id}`)) {
                        await markDone(group, `pollen-${message.id}`);
                        if (!token.actor.itemTypes?.effect?.some((e) => e.flags?.[MOD]?.pollen)) {
                            await applyPollen(token, ctx.outcome === "criticalFailure" ? 2 : 1, k);
                        }
                    }
                    break;
                }
                if (token) await processImpulseTarget(group, token);
                break;
            }
            case "attack-roll": {
                await processImpulseAttackEffects(message);
                // damage rolled before this attack (Magnetic Pinions' later attacks) applies to it too
                const analysis = analyzeImpulse(item);
                const dmg = damagesIn(group).reverse().find((m) => matchLink(analysis, m.rolls?.[0])?.role === "attack");
                if (dmg) await processImpulseAttackDamage(dmg, group, analysis, item);
                break;
            }
            case "damage-roll": {
                if (message.rolls?.[0]?.options?.evaluatePersistent) break;
                if (await Extra.lightningRodDamage(message, item)) break;
                const analysis = analyzeImpulse(item);
                const link = matchLink(analysis, message.rolls?.[0]);
                if (link?.role === "attack" || (!link && analysis.attack && ctx.sourceType === "attack")) {
                    await processImpulseAttackDamage(message, group, analysis, item);
                } else if (link?.role === "heal" || (!link && rollSignature(message.rolls?.[0]).healing)) {
                    await processImpulseHealing(message, group, item);
                } else if (setting("kinSaves") && link && ["save", "fail", "critFail"].includes(link.role)) {
                    const tokens = new Map();
                    for (const tok of targetsFor(message, group)) tokens.set(tok.uuid, tok);
                    for (const m of groupMessages(group)) {
                        if (ctxOf(m)?.type !== "saving-throw") continue;
                        const tok = tokenOfCheckMessage(m);
                        if (tok) tokens.set(tok.uuid, tok);
                    }
                    for (const tok of tokens.values()) await processImpulseTarget(group, tok);
                }
                break;
            }
        }
    } catch (err) {
        warn("Error while handling a kineticist message", err);
    }
}

/** GM: PF2e Toolbelt's Target Helper recorded a save on an impulse card */
export async function onUpdateGM(message, changes) {
    // A result the GM adjusted
    if (changes?.flags?.pf2e?.context?.outcome) {
        const ctx = ctxOf(message);
        const blast = blastAttackInfo(message);
        if (blast) return redoAdjustedBlast(message, blast);
        if (ctx?.type === "saving-throw" && setting("kinSaves")) {
            const group = groupOf(message);
            const token = tokenOfCheckMessage(message);
            if (token && impulseItemOf(group)) await processImpulseTarget(group, token);
            return;
        }
    }
    // Reyzor's PF2e Target Helper wrote a result into its rows
    if (changes?.flags?.[RTH]?.saves?.targets && setting("kinSaves") && impulseItemOf(message)) {
        const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
        for (const id of Object.keys(rthRows(message) ?? {})) {
            const token = scene?.tokens?.get?.(id);
            if (token) await processImpulseTarget(groupOf(message), token);
        }
    }
    // The area was placed after the impulse was used: roll the NPCs' saves now
    const placed = changes?.flags?.[ENGINE]?.targets || changes?.flags?.[ENGINE]?.awaitingArea === false;
    if (placed && !awaitingArea(message) && isUseCard(message) && impulseItemOf(message)) {
        const tokens = targetsFor(message, message);
        await rollNpcSaves(message, tokens);
        // Effects the impulse links, held back while the area was being placed
        if (changes?.flags?.[ENGINE]?.awaitingArea === false && !isDone(message, "use-effects")) {
            await markDone(message, "use-effects");
            await Extra.applyUseEffects(message, message.item, tokens).catch((err) => warn(err));
        }
    }
    if (changes?.flags?.[MOD]?.variant && isUseCard(message)) {
        const tokens = new Map();
        for (const m of groupMessages(message)) {
            if (ctxOf(m)?.type !== "saving-throw") continue;
            const tok = tokenOfCheckMessage(m);
            if (tok) tokens.set(tok.uuid, tok);
        }
        for (const tok of tokens.values()) await processImpulseTarget(message, tok);
        return;
    }
    // A save written into the card's own Saves list
    if ((changes?.flags?.[MOD]?.saves || changes?.flags?.[ENGINE]?.saves) && setting("kinSaves") && impulseItemOf(message)) {
        const group = groupOf(message);
        const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
        for (const [id, data] of Object.entries(storedSaves(message))) {
            const token = resolveTokens([data.token].filter(Boolean))[0] ?? scene?.tokens?.get?.(id);
            if (token) await processImpulseTarget(group, token);
        }
    }
    if (!changes?.flags?.[TOOLBELT]?.targetHelper || !setting("kinSaves")) return;
    if (!impulseItemOf(message)) return;
    const group = groupOf(message);
    const ids = new Set();
    for (const variant of Object.values(toolbeltData(message)?.saveVariants ?? {})) for (const id of Object.keys(variant?.saves ?? {})) ids.add(id);
    const tokens = [...targetsFor(message, group), ...targetsFor(group, group)].filter((tok) => ids.has(tok.id));
    const seen = new Set();
    for (const token of tokens) {
        if (seen.has(token.uuid)) continue;
        seen.add(token.uuid);
        await processImpulseTarget(group, token);
    }
}

/* -------------------------------------------- */
/*  Area impulses: damage after the area and the saves */
/* -------------------------------------------- */

/** Is the card's area still being placed (General Automations holds saves and targets until it is)? */
export function awaitingArea(message) {
    return !!message?.flags?.[ENGINE]?.awaitingArea;
}

/** Will General Automations ask this client to place the impulse's area? */
export function placesAreaFirst(item) {
    const spell = game.modules.get(ENGINE);
    if (!spell?.active) return false;
    try {
        if (!game.settings.get(ENGINE, "autoPlaceAreas")) return false;
    } catch {
        return false;
    }
    return !!item?.system?.area?.type || /@Template\[/i.test(item?.system?.description?.value ?? "");
}

const deferred = new Map();

/**
 * Roll an area impulse's damage once its area is placed and every creature in it has rolled its save.
 * Gives up quietly if the area is never placed (the card's damage link still works), and rolls anyway if some
 * saves are still missing after the wait (late saves are still applied when they come in).
 */
export function deferAreaDamage(card, item, raw) {
    if (deferred.has(card.id)) return;
    const waitSaves = Math.max(0, Number(setting("kinDamageWait")) || 0) * 1000;
    const state = { card: card.id, item, raw, saveTimer: null, done: false, hooks: [] };
    const finish = () => {
        state.done = true;
        clearTimeout(state.saveTimer);
        clearTimeout(state.giveUp);
        for (const [hook, id] of state.hooks) Hooks.off(hook, id);
        deferred.delete(card.id);
    };
    const roll = async (tokens) => {
        if (state.done) return;
        finish();
        await More.prepareDesertWind(item.actor, item, tokens).catch(() => null);
        await rollInlineDamage({ message: game.messages.get(state.card), item, raw, targets: tokens });
    };
    const check = () => {
        if (state.done) return;
        const message = game.messages.get(state.card);
        if (!message) return finish();
        if (awaitingArea(message)) return; // still being placed
        const uuids = message.flags?.[ENGINE]?.targets;
        let tokens;
        if (Array.isArray(uuids)) tokens = resolveTokens(uuids);
        else if (message.flags?.[ENGINE]?.awaitingArea === false) tokens = targetsFor(message, message); // placement cancelled: use targets
        else return; // not placed yet
        if (!tokens.length) return finish(); // nobody in the area
        if (tokens.every((tok) => savesIn(message, tok).length > 0)) return void roll(tokens);
        if (!state.saveTimer && waitSaves > 0) state.saveTimer = setTimeout(() => roll(tokens).catch((err) => warn(err)), waitSaves);
    };
    const later = () => setTimeout(check, 50);
    state.hooks.push(["updateChatMessage", Hooks.on("updateChatMessage", later)]);
    state.hooks.push(["createChatMessage", Hooks.on("createChatMessage", later)]);
    state.giveUp = setTimeout(finish, 15 * 60 * 1000);
    deferred.set(card.id, state);
    check();
}

export const _test = { analyzeImpulse, matchLink, savePlan, effectsFor, extrasFor, primarySave, groupOf, processImpulseTarget };
