/**
 * Shared helpers for Nuroch's Class Automation.
 * Reading ability text (degrees of success, inline damage, conditions, durations), applying damage the way the
 * system's own "apply damage" button does, and bookkeeping on chat messages. Class files build on these.
 */

export const MOD = "pf2e-nuroch-class-automation";
export const TOOLBELT = "pf2e-toolbelt";
export const WORKBENCH = "xdy-pf2e-workbench";
/** Lets the Shield Block module tie an applied hit back to its chat message */
export const SHIELD_HINT = "pf2e-shield-block-prompt-message";

export const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
export const SAVE_MULTIPLIER = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 };
export const SAVE_TYPES = ["fortitude", "reflex", "will"];
const ENGLISH_LABELS = {
    criticalSuccess: "Critical Success",
    success: "Success",
    failure: "Failure",
    criticalFailure: "Critical Failure",
};
export const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10 };

/* -------------------------------------------- */
/*  Basics                                      */
/* -------------------------------------------- */

export const setting = (key) => game.settings.get(MOD, key);
export const t = (key, data) => (data ? game.i18n.format(`${MOD}.${key}`, data) : game.i18n.localize(`${MOD}.${key}`));
export const log = (...args) => console.log(`${MOD} |`, ...args);
export const warn = (...args) => console.warn(`${MOD} |`, ...args);
export const isActiveGM = () => !!game.users.activeGM?.isSelf;
export const ctxOf = (message) => message?.flags?.pf2e?.context ?? null;
export const originOf = (message) => message?.flags?.pf2e?.origin ?? null;

export function esc(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function stripTags(html) {
    return String(html ?? "")
        .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
        .replace(/@\w+\[([^\]]*)\]/g, (_, inner) => inner.split(".").pop())
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function degreeLabel(degree) {
    const key = `PF2E.Check.Result.Degree.Check.${degree}`;
    const localized = game.i18n.localize(key);
    return localized === key ? ENGLISH_LABELS[degree] : localized;
}

export function moduleActive(id) {
    return !!game.modules.get(id)?.active;
}

export function otherSetting(module, key) {
    if (!moduleActive(module)) return null;
    try {
        return game.settings.get(module, key);
    } catch {
        return null;
    }
}

/* -------------------------------------------- */
/*  Chat messages                               */
/* -------------------------------------------- */

export function messagesAround(message) {
    const list = game.messages.contents;
    let index = list.indexOf(message);
    if (index < 0) index = list.findIndex((m) => m.id === message.id);
    return { list, index: index < 0 ? list.length - 1 : index };
}

/** The item a message came from: the origin flag, or the item of a self-effect card */
export function itemUuidOf(message) {
    const origin = originOf(message)?.uuid;
    if (origin) return origin;
    if (ctxOf(message)?.type === "self-effect") return message.item?.uuid ?? null;
    return null;
}

export function sameSource(a, b) {
    const ua = itemUuidOf(a);
    return !!ua && ua === itemUuidOf(b);
}

export function toolbeltData(message) {
    return message?.flags?.[TOOLBELT]?.targetHelper ?? null;
}

export function resolveTokens(uuids) {
    const tokens = [];
    for (const uuid of uuids ?? []) {
        if (typeof uuid !== "string") continue;
        let doc = null;
        try {
            doc = fromUuidSync(uuid);
        } catch {
            doc = null;
        }
        if (doc?.actor && !tokens.some((t) => t.uuid === doc.uuid)) tokens.push(doc);
    }
    return tokens;
}

/**
 * The creature that rolled a check. The system stores its token as a plain id in the roll's context
 * (context.token = token.id), so resolve it through the message's speaker and scene rather than as a UUID.
 */
export function tokenOfCheckMessage(message) {
    if (message.token) return message.token;
    const ctx = ctxOf(message);
    const id = ctx?.token ?? message.speaker?.token ?? null;
    const sceneId = message.speaker?.scene ?? null;
    const scene = (sceneId && game.scenes?.get?.(sceneId)) || canvas?.scene || null;
    const fromScene = id && scene?.tokens?.get?.(id);
    if (fromScene) return fromScene;
    return message.actor?.getActiveTokens?.(true, true)?.[0] ?? null;
}

/** Which save a saving-throw message was: Fortitude, Reflex or Will */
export function saveTypeOf(message) {
    const name = message?.flags?.pf2e?.modifierName;
    if (SAVE_TYPES.includes(name)) return name;
    const domains = ctxOf(message)?.domains ?? [];
    return SAVE_TYPES.find((s) => domains.includes(s)) ?? null;
}

/* -- "done" bookkeeping, stored on the message that started it all -- */

const doneLocal = new Set();

export function isDone(group, key) {
    return doneLocal.has(`${group.id}|${key}`) || !!group.flags?.[MOD]?.done?.[key];
}

export async function markDone(group, key) {
    doneLocal.add(`${group.id}|${key}`);
    try {
        await group.update({ [`flags.${MOD}.done.${key}`]: true });
    } catch (err) {
        log("Could not store progress on the chat message:", err?.message);
    }
}

export function toolbeltApplied(damageMessage, token, rollIndex = 0) {
    return !!toolbeltData(damageMessage)?.applied?.[token.id]?.[rollIndex];
}

export async function markToolbeltApplied(damageMessage, token, rollIndex = 0) {
    if (!toolbeltData(damageMessage)) return;
    try {
        await damageMessage.update({ [`flags.${TOOLBELT}.targetHelper.applied.${token.id}.${rollIndex}`]: true });
    } catch (err) {
        log("Could not mark the Toolbelt row as applied:", err?.message);
    }
}

/** A whispered note to the GMs (and optionally the owners of an actor) */
export async function postNote(html, { actor = null, speaker = null, owners = true, gmOnly = false } = {}) {
    const ids = new Set(game.users.filter((u) => u.isGM).map((u) => u.id));
    if (!gmOnly && owners && actor) {
        for (const u of game.users) if (!u.isGM && actor.testUserPermission?.(u, "OWNER")) ids.add(u.id);
    }
    try {
        await ChatMessage.create({
            content: `<div class="pnca-note">${html}</div>`,
            whisper: [...ids],
            speaker: speaker ?? (actor ? ChatMessage.getSpeaker({ actor }) : { alias: t("Chat.Speaker") }),
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Could not post a note", err);
    }
}

/* -------------------------------------------- */
/*  Damage                                      */
/* -------------------------------------------- */

export function damageRollClass(fallbackRoll = null) {
    return globalThis.CONFIG?.Dice?.rolls?.find((r) => r.name === "DamageRoll") ?? fallbackRoll?.constructor ?? null;
}

/** Mirrors the system's "apply damage" button for one token */
export async function applyRoll(damage, token, { message = null, item = null, origin = null, outcome = null } = {}) {
    const actor = token?.actor;
    // Persistent damage counts as 0 in a roll's total until it's rolled at the end of a turn, so a roll that only
    // adds persistent damage still has to be applied (the system turns it into the condition)
    const addsPersistent = (damage?.instances ?? []).some((i) => i.persistent);
    if (!damage || !actor || (!(damage.total > 0) && !addsPersistent)) return null;
    const ctx = ctxOf(message);
    const options = [...(ctx?.options ?? [])];
    const originOptions = options.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self/, "origin"));
    const originActor = message?.actor ?? origin;
    if (actor.alliance && originActor) {
        options.push(`origin:${actor.alliance === originActor.alliance ? "ally" : "enemy"}`);
    }
    if (!options.some((o) => o.startsWith("target"))) options.push(...actor.getSelfRollOptions("target"));
    const clone = actor.getContextualClone(originOptions, []);
    const rollOptions = new Set([
        ...options.filter((o) => !/^(?:self|target)(?::|$)/.test(o)),
        ...originOptions,
        ...clone.getSelfRollOptions(),
    ]);
    const params = {
        damage,
        token,
        item: message?.item ?? item,
        skipIWR: false,
        rollOptions,
        shieldBlockRequest: false,
        outcome: outcome ?? ctx?.outcome,
    };
    if (message) params[SHIELD_HINT] = message.id;
    // General Automation's damage rows then show it as applied, so nobody applies it again by hand
    const engine = globalThis.NurochEngine;
    const taken = engine?.captureTaken ? await engine.captureTaken(actor, () => clone.applyDamage(params), { row: message }) : (await clone.applyDamage(params), null);
    const base = Number(message?.rolls?.[0]?.total) || 0;
    const how = !base ? "full" : damage.total >= base * 2 ? "double" : damage.total < base ? "half" : "full";
    await engine?.markApplied?.(message, token, { amount: damage.total, how, taken });
    return damage.total;
}

/** Show a roll the module applied itself (a doubled result, extra damage from the text), marked as applied */
export async function postAppliedRoll(roll, { actor = null, speakerToken = null, flavor = "", token = null, whisper = [] } = {}) {
    const flags = { [MOD]: { display: true } };
    if (token && moduleActive(TOOLBELT)) {
        flags[TOOLBELT] = { targetHelper: { type: "damage", targets: [token.uuid], applied: { [token.id]: { 0: true } } } };
    }
    try {
        await roll.toMessage({
            speaker: ChatMessage.getSpeaker({ actor, token: speakerToken }),
            flavor: `<div class="pnca-flavor">${flavor}</div>`,
            flags,
            whisper: whisper ?? [],
        });
    } catch (err) {
        log("Could not post the roll:", err?.message);
    }
}

/** Roll a formula, show it, and apply it to a token */
export async function rollAndApply(formula, token, { rollData = {}, item = null, origin = null, originToken = null, flavor = "", mult = 1 } = {}) {
    const RollClass = damageRollClass();
    if (!RollClass || !token?.actor) return null;
    try {
        const roll = await new RollClass(formula, rollData).evaluate();
        const final = mult === 1 ? roll : roll.alter(mult, 0);
        // Persistent damage just becomes a condition (the system says so in chat); anything else gets a card
        if (!(final.instances ?? []).every((i) => i.persistent)) {
            await postAppliedRoll(final, { actor: origin, speakerToken: originToken, flavor, token });
        }
        await applyRoll(final, token, { item, origin });
        return final;
    } catch (err) {
        warn(`Could not roll ${formula}`, err);
        return null;
    }
}

/**
 * Build a roll with separate multipliers for regular and persistent damage ("half damage and no persistent
 * damage"), using the same instance-cloning approach as DamageRoll#alter.
 */
export function splitAlter(roll, mainMult, persMult, onlyTypes = null) {
    if (onlyTypes?.length) {
        roll = filterTypes(roll, onlyTypes);
        if (!roll) return null;
    }
    const instances = roll?.instances ?? [];
    const regular = instances.filter((i) => !i.persistent);
    const persistent = instances.filter((i) => i.persistent);
    const effectiveMain = regular.length ? mainMult : persMult;
    const effectivePers = persistent.length ? persMult : mainMult;
    if (effectiveMain === effectivePers) return effectiveMain > 0 ? (effectiveMain === 1 ? roll : roll.alter(effectiveMain, 0)) : null;

    const Pool = roll.terms?.[0]?.constructor;
    const Instance = instances[0]?.constructor;
    const RollClass = roll.constructor;
    if (!Pool?.fromRolls || !Instance?.fromData || !RollClass?.fromTerms) {
        return mainMult > 0 ? roll.alter(mainMult, 0) : null;
    }
    const build = (list, mult) => {
        if (!list.length || mult <= 0) return [];
        const sub = RollClass.fromTerms([Pool.fromRolls(list.map((i) => Instance.fromData(i.toJSON())))]);
        return (mult === 1 ? sub : sub.alter(mult, 0)).instances;
    };
    const kept = [...build(regular, mainMult), ...build(persistent, persMult)];
    return kept.length ? RollClass.fromTerms([Pool.fromRolls(kept)]) : null;
}

export function filterTypes(roll, types) {
    const instances = roll?.instances ?? [];
    const kept = instances.filter((i) => types.includes(String(i.type).toLowerCase()));
    if (kept.length === instances.length) return roll;
    if (!kept.length) return null;
    const Pool = roll.terms?.[0]?.constructor;
    const Instance = instances[0]?.constructor;
    if (!Pool?.fromRolls || !Instance?.fromData || !roll.constructor?.fromTerms) return null;
    return roll.constructor.fromTerms([Pool.fromRolls(kept.map((i) => Instance.fromData(i.toJSON())))]);
}

/** What a rolled damage message deals: types, whether it has dice, persistent, healing */
export function rollSignature(roll) {
    const instances = roll?.instances ?? [];
    const types = new Set(instances.map((i) => String(i.type ?? "untyped").toLowerCase()));
    const formula = String(roll?.formula ?? "");
    return {
        types,
        persistent: instances.length > 0 && instances.every((i) => i.persistent),
        hasDice: /\d*d\d+/i.test(formula),
        healing: types.has("healing") || types.has("vitality-healing"),
    };
}

/* -------------------------------------------- */
/*  Reading ability text                        */
/* -------------------------------------------- */

export function rawDescription(item) {
    return item?._source?.system?.description?.value ?? item?.system?.description?.value ?? "";
}

function degreeLabels() {
    const labels = new Set();
    for (const degree of DEGREES) {
        labels.add(ENGLISH_LABELS[degree].toLowerCase());
        labels.add(degreeLabel(degree).toLowerCase());
    }
    return [...labels].sort((a, b) => b.length - a.length);
}

export function labelToDegree(label) {
    const lower = String(label).toLowerCase().replace(/:$/, "").trim();
    return DEGREES.find((d) => ENGLISH_LABELS[d].toLowerCase() === lower || degreeLabel(d).toLowerCase() === lower) ?? null;
}

/** Paragraphs and list items of a description, each with its bold label if it starts with one */
export function paragraphsOf(html) {
    const out = [];
    const regex = /<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    for (const m of String(html).matchAll(regex)) {
        const body = m[2];
        const label = body.match(/^\s*<strong>\s*([^<]+?)\s*<\/strong>/i)?.[1]?.replace(/:$/, "").trim() ?? null;
        out.push({ html: body, label, index: m.index });
    }
    return out;
}

const NON_VARIANT_LABEL = /^(?:level|heightened|trigger|requirements?|frequency|cost|special|effect|prerequisites?|access|amp|craft requirements)\b/i;

/** "Shards" / "Spines", "Spring" / "Winter": bold labels at the start of a paragraph that aren't degrees or headers */
export function variantLabel(label) {
    if (!label || labelToDegree(label) || NON_VARIANT_LABEL.test(label)) return null;
    if (/^\(?\d/.test(label)) return null;
    return label;
}

/**
 * Replace inline tags (@Damage[...], @Check[...], @UUID[...]{...}) by placeholders so sentences can be split safely.
 * Returns the masked text and the list of tags in order.
 */
export function maskTags(html) {
    const tags = [];
    let out = "";
    let i = 0;
    const s = String(html);
    while (i < s.length) {
        const m = s.slice(i).match(/^@(\w+)\[/);
        if (m) {
            let depth = 0;
            let j = i + 1 + m[1].length;
            for (; j < s.length; j++) {
                if (s[j] === "[") depth++;
                else if (s[j] === "]" && --depth === 0) break;
            }
            const inner = s.slice(i + 2 + m[1].length, j);
            let end = j + 1;
            const label = s.slice(end).match(/^\{[^}]*\}/);
            if (label) end += label[0].length;
            tags.push({ kind: m[1], inner, label: label ? label[0].slice(1, -1) : "", raw: s.slice(i, end) });
            out += `\u0001${tags.length - 1}\u0002`;
            i = end;
            continue;
        }
        out += s[i];
        i++;
    }
    return { text: out, tags };
}

export function unmask(text, tags) {
    return String(text).replace(/\u0001(\d+)\u0002/g, (_, n) => tags[Number(n)]?.raw ?? "");
}

/** Sentences of a masked paragraph (tags stay whole) */
export function sentencesOf(maskedHtml) {
    return String(maskedHtml)
        .split(/(?<=[.!?])\s+(?=[A-Z\u0001<(])|(?<=;)\s+|<br\s*\/?>/)
        .map((s) => s.trim())
        .filter(Boolean);
}

export function parseCheckTag(inner) {
    const parts = String(inner).split("|").map((p) => p.trim());
    const params = {};
    for (const p of parts.slice(1)) {
        const [k, ...v] = p.split(":");
        params[k.trim()] = v.length ? v.join(":").trim() : true;
    }
    return { type: parts[0], basic: params.basic === true, against: params.against ?? params.defense ?? null, params };
}

export function parseDamageTag(inner) {
    const formula = String(inner).split("|")[0].replace(/^formula:/, "").trim();
    const types = new Set();
    let persistent = false;
    for (const m of formula.matchAll(/\[([^\]\[]*)\]/g)) {
        for (const part of m[1].split(",").map((p) => p.trim().toLowerCase())) {
            if (!part) continue;
            if (part === "persistent") persistent = true;
            else if (!["precision", "splash"].includes(part) && !/^@/.test(part)) types.add(part);
        }
        if (/@actor\.flags/.test(m[1])) types.add("*");
    }
    if (!types.size) types.add("untyped");
    if (/\bbleed\b/.test(formula)) persistent = true;
    // Dice like "2d6", "(...)d6" or "1d4"; a flat "(2*floor(...)+1)[fire]" has none
    const hasDice = /\)\s*d\s*\d+|\d+\s*d\s*\d+/i.test(formula);
    return { formula, types, persistent, hasDice, healing: types.has("healing") || types.has("vitality-healing") };
}

/* -- Damage written into degree text -- */

export const AS_FAILURE = /\bas (?:a |the |on a )?failure|effects? of (?:a |the )?failure/i;
export const AS_SUCCESS = /\bas (?:a |the |on a )?success\b/i;
const CONDITIONAL_SENTENCE = /\bif\b|\bwho (?:is|are|was|were)\b|\balready\b|\bwhen(?:ever)?\b|\beach time\b|\bonce per\b/;

/** "half damage", "double damage", "full damage", "unaffected"… → multipliers for the main roll */
export function analyzeDamageText(text) {
    const sentences = ` ${String(text).toLowerCase()} `.split(/(?<=[.;!?])\s+/);
    const lower = ` ${sentences.filter((s) => !CONDITIONAL_SENTENCE.test(s)).join(" ")} `;
    if (/\bunaffected\b/.test(lower)) return { main: 0, pers: 0 };
    let main = null;
    let pers = null;
    const qualified = /\b(double|half|full|no)\b((?:\s+(?!damage\b)[\w'’-]+){0,4}?)\s+damage\b/g;
    for (const m of lower.matchAll(qualified)) {
        const mult = { double: 2, half: 0.5, full: 1, no: 0 }[m[1]];
        const words = m[2];
        if (/persistent|bleed/.test(words)) {
            pers ??= mult;
            if (/\binitial\b|\band\b/.test(words)) main ??= mult;
        } else {
            main ??= mult;
        }
    }
    if (pers === null && /\bpersistent\b/.test(lower)) pers = /\bno (?:[\w-]+ )?persistent\b/.test(lower) ? 0 : 1;
    if (main === null) {
        const withoutPersistent = lower.replace(/[^.;]*persistent[^.;]*/g, " ");
        if (/\b(?:takes?|deals?|suffers?)\b[^.;]*?\bdamage\b/.test(withoutPersistent)) main = 1;
    }
    return { main, pers };
}

/* -- Conditions and durations -- */

export function parseDuration(textAfter) {
    const plain = stripTags(textAfter).slice(0, 90);
    let m = plain.match(/^(?:\s|,)*(?:for|lasting) (\d+|a|an|one|two|three|four|five|six|ten) (round|minute|hour)s?\b/i);
    if (m) {
        const value = Number(m[1]) || NUMBER_WORDS[m[1].toLowerCase()] || 1;
        const unit = { round: "rounds", minute: "minutes", hour: "hours" }[m[2].toLowerCase()];
        return { value, unit, expiry: "turn-start", sustained: false };
    }
    m = plain.match(/^(?:\s|,)*until the (start|end) of (its|their|the target's|the creature's|your) (?:next )?turn/i);
    if (m) {
        const expiry = m[1].toLowerCase() === "start" ? "turn-start" : "turn-end";
        const yours = m[2].toLowerCase() === "your";
        return { value: yours ? 1 : 0, unit: "rounds", expiry, sustained: false, casterTurn: yours, targetTurn: !yours };
    }
    return null;
}

/** All @UUID links in some HTML, with the condition value from the label and any duration right after */
export function extractLinks(sectionHtml) {
    const links = [];
    const regex = /@UUID\[([^\]]+)\](?:\{([^}]*)\})?/g;
    for (const match of String(sectionHtml).matchAll(regex)) {
        const label = match[2] ?? "";
        const valueMatch = label.match(/(\d+)\s*$/);
        const after = sectionHtml.slice(match.index + match[0].length, match.index + match[0].length + 200);
        links.push({
            uuid: match[1],
            label,
            value: valueMatch ? Number(valueMatch[1]) : null,
            duration: parseDuration(after.split(/@UUID/)[0]),
        });
    }
    return links;
}

const PLAIN_CONDITIONS = [
    "blinded", "clumsy", "confused", "controlled", "dazzled", "deafened", "doomed", "drained", "enfeebled",
    "fascinated", "fatigued", "fleeing", "frightened", "grabbed", "immobilized", "off-guard", "paralyzed",
    "petrified", "prone", "restrained", "sickened", "slowed", "stunned", "stupefied", "unconscious",
];
const VALUED = new Set(["clumsy", "doomed", "drained", "enfeebled", "frightened", "sickened", "slowed", "stunned", "stupefied"]);
const NEGATED =
    /\b(?:no longer|not|isn't|aren't|wasn't|can't be|cannot be|immune|immunity|instead of|removes?|removed|reduces?|reduced|ends?|while|unless|except|already|prevents?|suppress(?:es)?|rather than|would be|as if|treated as|counteract|as long as|for as long as|becomes? (?:\w+ )?for the duration|any creature (?:that|who))\b[^.;]*$/i;

let conditionNameMap = null;
function conditionNames() {
    if (conditionNameMap) return conditionNameMap;
    conditionNameMap = new Map();
    for (const slug of PLAIN_CONDITIONS) {
        conditionNameMap.set(slug.replace(/-/g, "[- ]"), slug);
        const key = globalThis.CONFIG?.PF2E?.conditionTypes?.[slug];
        const label = key ? game.i18n.localize(key) : null;
        if (label && label !== key) conditionNameMap.set(escapeRegex(label.toLowerCase()), slug);
    }
    conditionNameMap.set("flat[- ]footed", "off-guard");
    return conditionNameMap;
}

/** Conditions named in plain text (not linked), e.g. "is blinded for 1 minute", "becomes stunned 1" */
export function plainConditions(sectionHtml) {
    const cleaned = String(sectionHtml).replace(/@\w+\[[^\]]*\](?:\{[^}]*\})?/g, " ¤ ");
    const text = stripTags(cleaned);
    const names = conditionNames();
    const pattern = [...names.keys()].sort((a, b) => b.length - a.length).join("|");
    const regex = new RegExp(`\\b(${pattern})\\b(?:\\s+(\\d+))?`, "gi");
    const found = [];
    for (const m of text.matchAll(regex)) {
        const word = m[1].toLowerCase();
        const slug = [...names.entries()].find(([re]) => new RegExp(`^${re}$`, "i").test(word))?.[1];
        if (!slug) continue;
        const before = text.slice(Math.max(0, m.index - 120), m.index).split(/[.;!?]/).pop();
        const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 160).split(/[.;!?]/)[0];
        const sentence = `${before} ${m[0]} ${rest}`.toLowerCase();
        if (NEGATED.test(before)) continue;
        if (/^\s*(?:condition|value)\b/i.test(rest)) continue;
        // "controlled or slowed": alternatives the GM picks, not both
        if (/^\s*or\b/i.test(rest) || /\bor\s*$/i.test(before)) continue;
        // "off-guard as long as it's impaled", "slowed after becoming unfrozen": tied to something else
        if (/^\s*(?:as long as|while)\b/i.test(rest) || /\bafter (?:becoming|being|it|the)\b/i.test(before)) continue;
        if (/\b(?:the|its|their|this|that|maximum of|minimum of|up to)\s*$/i.test(before)) continue;
        if (CONDITIONAL_SENTENCE.test(sentence) && !/critically fail|\bfail(?:s|ed)?\b/.test(sentence)) continue;
        const value = VALUED.has(slug) && m[2] ? Number(m[2]) : null;
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90);
        const existing = found.find((c) => c.slug === slug);
        const duration = parseDuration(after);
        if (existing) {
            existing.value = Math.max(existing.value ?? 0, value ?? 0) || null;
            existing.duration ??= duration;
        } else {
            found.push({ slug, value, duration });
        }
    }
    return found;
}

export function mergeLinks(base, extra) {
    const merged = base.map((l) => ({ ...l }));
    for (const link of extra) {
        const existing = merged.find((l) => l.uuid === link.uuid);
        if (!existing) merged.push({ ...link });
        else {
            existing.value = Math.max(existing.value ?? 0, link.value ?? 0) || null;
            existing.duration = link.duration ?? existing.duration;
        }
    }
    return merged;
}

export function mergePlain(base, extra) {
    const merged = base.map((c) => ({ ...c }));
    for (const c of extra) {
        const existing = merged.find((m) => m.slug === c.slug);
        if (!existing) merged.push({ ...c });
        else {
            existing.value = Math.max(existing.value ?? 0, c.value ?? 0) || null;
            existing.duration = c.duration ?? existing.duration;
        }
    }
    return merged;
}

/* -------------------------------------------- */
/*  Applying conditions and effects             */
/* -------------------------------------------- */

export async function setConditionAtLeast(actor, slug, value) {
    const existing = actor.itemTypes?.condition?.find((c) => c.slug === slug && !c.isLocked);
    if (existing) {
        const current = existing._source?.system?.value?.value;
        if (typeof current === "number" && value && current < value) {
            await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, value);
        }
        return;
    }
    await actor.increaseCondition(slug, value ? { value } : {});
}

export function conditionUuid(slug) {
    const condition = game.pf2e?.ConditionManager?.getCondition?.(slug);
    const fromDoc = condition?.sourceId || (condition?.uuid?.startsWith?.("Compendium.") ? condition.uuid : null);
    if (fromDoc) return fromDoc;
    const pack = game.packs?.get?.("pf2e.conditionitems");
    const entry = pack?.index?.find?.((e) => game.pf2e?.system?.sluggify?.(e.name) === slug);
    return entry ? `Compendium.pf2e.conditionitems.Item.${entry._id}` : null;
}

export function effectContext(origin, originToken, item, actor, token) {
    if (!origin?.uuid) return null;
    return {
        origin: { actor: origin.uuid, token: originToken?.uuid ?? null, item: item?.uuid ?? null, spellcasting: null, rollOptions: [] },
        target: { actor: actor.uuid, token: token?.uuid ?? null },
        roll: null,
    };
}

/**
 * How an effect is timed:
 * - "for 1 round", "for 1 minute", "until your next turn": measured from the user's turn (origin = user)
 * - "until the start/end of its next turn": measured from the target's own turn (origin = target),
 *   ending this round if the target hasn't acted yet, otherwise next round
 */
export function effectTiming(duration, { origin, originToken, item, actor, token }) {
    const { casterTurn: _c, targetTurn, ...effectDuration } = duration;
    if (targetTurn) {
        const combat = game.combat;
        const combatant = actor.combatant ?? combat?.combatants?.find?.((c) => c.actor === actor || c.tokenId === token?.id);
        if (combat?.started && combatant) {
            const index = combat.turns.indexOf(combatant);
            effectDuration.value = index > combat.turn ? 0 : 1;
        }
        return { duration: effectDuration, context: effectContext(actor, token, item, actor, token) };
    }
    return { duration: effectDuration, context: effectContext(origin, originToken, item, actor, token) };
}

export function durationLabel(duration) {
    if (duration.unit === "unlimited") return t("Duration.unlimited");
    if (duration.value === 0 || duration.casterTurn || duration.targetTurn) {
        return t(duration.expiry === "turn-end" ? "Duration.untilEnd" : "Duration.untilStart");
    }
    return `${duration.value} ${t(`Duration.${duration.unit}`)}`;
}

/** Add a condition; with a duration it becomes an effect that grants the condition and expires on time */
export async function addCondition({ actor, token, item, sourceName, degree, origin, originToken, slug, uuid, name, img, value, duration, forceEffect = false }) {
    const label = value ? `${name} ${value}` : name;
    if (!duration && forceEffect) duration = { value: -1, unit: "unlimited", expiry: null, sustained: false };
    const timing = duration && uuid ? effectTiming(duration, { origin, originToken, item, actor, token }) : null;
    if (timing) {
        const rule = { key: "GrantItem", uuid };
        if (value) rule.alterations = [{ mode: "override", property: "badge-value", value }];
        const why = degree ? `${esc(sourceName)} (${esc(degreeLabel(degree))})` : esc(sourceName);
        await actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: `${sourceName}: ${label}`,
                img,
                system: {
                    slug: `${MOD}-${slug}`,
                    description: { value: `<p>${why}: ${esc(label)}.</p>` },
                    duration: timing.duration,
                    tokenIcon: { show: false },
                    rules: [rule],
                    context: timing.context,
                },
                flags: { [MOD]: { source: sourceName } },
            },
        ]);
        return `${label} (${durationLabel(duration)})`;
    }
    await setConditionAtLeast(actor, slug, value);
    return label;
}

/** Apply linked conditions/effects and plain-text conditions to a token */
export async function applyLinksAndConditions({ links, plain, token, item, sourceName, degree, origin, originToken, plainText = true, forceEffect = false }) {
    const actor = token?.actor;
    if (!actor) return [];
    const applied = [];
    const linkedSlugs = new Set();
    for (const link of links ?? []) {
        let doc = null;
        try {
            doc = await fromUuid(link.uuid);
        } catch {
            doc = null;
        }
        if (!doc) continue;
        try {
            if (doc.type === "condition") {
                linkedSlugs.add(doc.slug);
                applied.push(
                    await addCondition({
                        actor, token, item, sourceName, degree, origin, originToken,
                        slug: doc.slug, uuid: doc.uuid, name: doc.name, img: doc.img, value: link.value, duration: link.duration, forceEffect,
                    }),
                );
            } else if (doc.type === "effect") {
                if (actor.itemTypes?.effect?.some((e) => e.sourceId === doc.uuid)) continue;
                const source = doc.toObject();
                source.system.context = effectContext(origin, originToken, item, actor, token);
                foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
                await actor.createEmbeddedDocuments("Item", [source]);
                applied.push(doc.name);
            }
        } catch (err) {
            warn(`Could not apply ${doc.name} to ${actor.name}`, err);
        }
    }
    if (plainText) {
        for (const c of plain ?? []) {
            if (linkedSlugs.has(c.slug)) continue;
            try {
                const condition = game.pf2e?.ConditionManager?.getCondition?.(c.slug);
                applied.push(
                    await addCondition({
                        actor, token, item, sourceName, degree, origin, originToken,
                        slug: c.slug, uuid: conditionUuid(c.slug), name: condition?.name ?? c.slug, img: condition?.img,
                        value: c.value, duration: c.duration, forceEffect,
                    }),
                );
            } catch (err) {
                warn(`Could not apply ${c.slug} to ${actor.name}`, err);
            }
        }
    }
    return applied;
}

/** Add an effect from a compendium UUID to an actor, replacing an older copy so its duration starts over */
export async function addEffectFromUuid(actor, uuid, { origin = null, originToken = null, item = null, token = null, replace = true } = {}) {
    let doc = null;
    try {
        doc = await fromUuid(uuid);
    } catch {
        doc = null;
    }
    if (!doc || !actor) return null;
    if (replace) {
        const old = actor.itemTypes?.effect?.filter((e) => e.sourceId === doc.uuid || e.sourceId === uuid) ?? [];
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    }
    const source = doc.toObject();
    const ctx = effectContext(origin ?? actor, originToken ?? token, item, actor, token);
    if (ctx) source.system.context = ctx;
    foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
    const [created] = (await actor.createEmbeddedDocuments("Item", [source])) ?? [];
    return created ?? null;
}

/* -------------------------------------------- */
/*  Tokens, combat and dialogs                  */
/* -------------------------------------------- */

export function tokenOf(actor) {
    return actor?.getActiveTokens?.(true, true)?.[0] ?? actor?.token ?? null;
}

/** Distance in feet between two token documents, as the system measures it */
export function distanceBetween(a, b) {
    const ta = a?.object ?? a;
    const tb = b?.object ?? b;
    try {
        if (typeof ta?.distanceTo === "function") return ta.distanceTo(tb);
    } catch {
        /* fall through */
    }
    return Infinity;
}

/** "this round" key: changes every combat round, constant outside combat per turn of real time */
export function roundKey() {
    const combat = game.combat;
    if (combat?.started) return `${combat.id}:${combat.round}`;
    return null;
}

export function isEnemyOf(actor, other) {
    if (!actor || !other) return false;
    if (typeof other.isEnemyOf === "function") return other.isEnemyOf(actor);
    return !!actor.alliance && !!other.alliance && actor.alliance !== other.alliance;
}

/** Ask the current user to pick one option; resolves to the value or null */
export async function choose({ title, content = "", options }) {
    if (!options?.length) return null;
    if (options.length === 1 && !content) return options[0].value;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return options[0].value;
    try {
        const result = await DialogV2.wait({
            window: { title },
            content: content ? `<p>${content}</p>` : "",
            buttons: [
                ...options.map((o, i) => ({ action: `opt${i}`, label: o.label, default: i === 0, callback: () => o.value })),
                { action: "none", label: t("Dialog.Skip"), callback: () => null },
            ],
            rejectClose: false,
        });
        return result ?? null;
    } catch {
        return null;
    }
}

/* -------------------------------------------- */
/*  Asking the right user, acting as the GM     */
/* -------------------------------------------- */

/** Called after damage is applied anywhere: fn({ actor, token, damage, params, lost, hpAfter }) */
export const afterDamageHandlers = [];

export const Q_ASK = `${MOD}.ask`;
export const Q_GM = `${MOD}.gm`;

/** Who answers questions about an actor: an active player who owns it, otherwise the active GM */
export function responderFor(actor) {
    const players = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return players.find((u) => u.character?.id === actor?.id) ?? players[0] ?? game.users.activeGM ?? null;
}

const askHandlers = { rollSave: (data) => onRollSaveAsked(data) };
const gmHandlers = {};
export function onAsk(kind, fn) {
    askHandlers[kind] = fn;
}
export function onGM(action, fn) {
    gmHandlers[action] = fn;
}

/**
 * A creature on the players' side rolls its own saves: anything a player owns, and every player character or
 * familiar, even one only the GM owns
 */
export function isPlayerCreature(actor) {
    if (!actor) return false;
    if (actor.hasPlayerOwner) return true;
    return ["character", "familiar"].includes(actor.type);
}

/**
 * Ask a player creature's owner (or the GM when they aren't here) to roll a save, without waiting on the caller.
 * Resolves to the degree of success (0-3), or null if it wasn't rolled.
 */
export async function promptSave(token, { saveType, dc, item = null, origin = null, extraRollOptions = [], alternatives = [] }) {
    if (!token?.actor || typeof dc !== "number") return null;
    const data = { kind: "rollSave", token: token.uuid, saveType, dc, item: item?.uuid ?? null, origin: origin?.uuid ?? null, extraRollOptions, alternatives };
    const answer = await askOwner(token.actor, data, 600_000);
    return typeof answer?.degree === "number" ? answer.degree : null;
}

async function onRollSaveAsked(data) {
    let token = null, item = null, origin = null;
    try {
        token = await fromUuid(data.token);
        item = data.item ? await fromUuid(data.item) : null;
        origin = data.origin ? await fromUuid(data.origin) : null;
    } catch {
        /* not visible here */
    }
    const actor = token?.actor;
    if (!actor) return null;
    const label = (slug) => game.i18n.localize(CONFIG.PF2E?.saves?.[slug] ?? CONFIG.PF2E?.skills?.[slug]?.label ?? CONFIG.PF2E?.skills?.[slug] ?? slug);
    const showDC = (() => {
        try {
            return game.user.isGM || !!game.pf2e?.settings?.metagame?.dcs;
        } catch {
            return game.user.isGM;
        }
    })();
    const options = [data.saveType, ...(data.alternatives ?? [])];
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const choice = await DialogV2?.wait({
        window: { title: t("Dialog.SaveTitle", { name: token.name }), icon: "fa-solid fa-shield-halved" },
        content: `<p>${t("Dialog.SaveContent", { target: esc(token.name), item: esc(item?.name ?? ""), save: esc(options.map(label).join(" / ")), dc: showDC ? ` (DC ${data.dc})` : "" })}</p>`,
        buttons: [
            ...options.map((slug, i) => ({ action: slug, label: label(slug), icon: "fa-solid fa-dice-d20", default: i === 0, callback: () => slug })),
            { action: "later", label: t("Dialog.SaveLater"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!choice) return null;
    const statistic = actor.saves?.[choice] ?? actor.getStatistic?.(choice) ?? actor.skills?.[choice];
    if (!statistic) return null;
    const roll = await statistic.roll({ dc: { value: data.dc }, item, origin, token, extraRollOptions: data.extraRollOptions ?? [] });
    const degree = typeof roll?.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll?.options?.degreeOfSuccess;
    return { degree: typeof degree === "number" ? degree : null };
}

export async function handleAsk(data) {
    const fn = askHandlers[data?.kind];
    return fn ? fn(data) : null;
}

export async function handleGM(data) {
    if (!isActiveGM()) return null;
    const fn = gmHandlers[data?.action];
    return fn ? fn(data) : null;
}

/** Ask the actor's owner (a dialog on their screen); resolves to their answer or null */
export async function askOwner(actor, data, timeout = 60_000) {
    const user = responderFor(actor);
    if (!user) return null;
    if (user.isSelf) return handleAsk(data);
    try {
        return await user.query(Q_ASK, data, { timeout });
    } catch (err) {
        log("No answer:", err?.message);
        return null;
    }
}

/** Run something with GM permissions (directly if this is the GM) */
export async function asGM(data) {
    if (isActiveGM()) return handleGM(data);
    const gm = game.users.activeGM;
    if (!gm) return null;
    try {
        return await gm.query(Q_GM, data, { timeout: 30_000 });
    } catch (err) {
        warn("The GM couldn't do it:", err?.message);
        return null;
    }
}

export function confirmDialog({ title, content }) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return Promise.resolve(false);
    return DialogV2.confirm({ window: { title }, content: `<p>${content}</p>`, rejectClose: false, modal: false }).then((r) => !!r).catch(() => false);
}

/* -------------------------------------------- */
/*  Tokens on the canvas                        */
/* -------------------------------------------- */

export function gridSize(scene = canvas?.scene) {
    return canvas?.grid?.size ?? scene?.grid?.size ?? 100;
}

export function gridDistance(scene = canvas?.scene) {
    return scene?.grid?.distance ?? canvas?.grid?.distance ?? 5;
}

export function tokenCenter(doc, pos = null) {
    const size = gridSize(doc?.parent);
    const x = pos?.x ?? doc.x;
    const y = pos?.y ?? doc.y;
    return { x: x + ((doc.width ?? 1) * size) / 2, y: y + ((doc.height ?? 1) * size) / 2 };
}

/** Feet between two points, Chebyshev-style like PF2e's 5-foot squares (diagonals ignored for short pushes) */
export function feetBetween(a, b, scene = canvas?.scene) {
    const size = gridSize(scene);
    const dx = Math.abs(a.x - b.x) / size;
    const dy = Math.abs(a.y - b.y) / size;
    const diag = Math.min(dx, dy);
    const straight = Math.max(dx, dy) - diag;
    // 5-10-5 diagonals
    return Math.round((straight + diag + Math.floor(diag / 2)) * gridDistance(scene));
}

function collides(doc, from, to) {
    try {
        const token = doc.object;
        if (token?.checkCollision) return !!token.checkCollision(to, { origin: from, type: "move", mode: "any" });
        const backend = CONFIG.Canvas?.polygonBackends?.move;
        if (backend?.testCollision) return !!backend.testCollision(from, to, { type: "move", mode: "any" });
    } catch {
        /* no walls info */
    }
    return false;
}

/** Push a token straight away from a point by up to `feet`, square by square, stopping at walls */
export function pushDestination(doc, fromPoint, feet) {
    const size = gridSize(doc.parent);
    const squares = Math.floor(feet / gridDistance(doc.parent));
    const start = tokenCenter(doc);
    let dx = start.x - fromPoint.x;
    let dy = start.y - fromPoint.y;
    if (!dx && !dy) dx = 1;
    // snap to one of the 8 grid directions
    const angle = Math.atan2(dy, dx);
    const step = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const sx = Math.round(Math.cos(step));
    const sy = Math.round(Math.sin(step));
    let pos = { x: doc.x, y: doc.y };
    for (let i = 0; i < squares; i++) {
        const next = { x: pos.x + sx * size, y: pos.y + sy * size };
        if (collides(doc, tokenCenter(doc, pos), tokenCenter(doc, next))) break;
        pos = next;
    }
    return pos;
}

/** Move a token (GM does it if this user can't) */
export async function moveToken(doc, { x, y, elevation } = {}) {
    if (!doc) return;
    const update = {};
    if (typeof x === "number") update.x = x;
    if (typeof y === "number") update.y = y;
    if (typeof elevation === "number") update.elevation = elevation;
    if (!Object.keys(update).length) return;
    if (doc.isOwner || isActiveGM()) {
        try {
            await doc.update(update, { [MOD]: { forced: true } });
            return;
        } catch (err) {
            warn("Could not move the token", err);
        }
    }
    await asGM({ action: "move", tokenUuid: doc.uuid, ...update });
}

onGM("move", async ({ tokenUuid, x, y, elevation }) => {
    const doc = await fromUuid(tokenUuid);
    if (!doc) return false;
    const update = {};
    if (typeof x === "number") update.x = x;
    if (typeof y === "number") update.y = y;
    if (typeof elevation === "number") update.elevation = elevation;
    await doc.update(update, { [MOD]: { forced: true } });
    return true;
});

/** Let the user click a square within `maxFeet` of `origin` (a point); resolves to a top-left point or null */
export function pickPoint({ origin = null, maxFeet = Infinity, squares = 1, hint = "" } = {}) {
    if (!canvas?.ready) return Promise.resolve(null);
    if (hint) ui.notifications?.info(hint);
    return new Promise((resolve) => {
        const size = gridSize() * squares;
        const snap = () => {
            const p = canvas.mousePosition ?? { x: 0, y: 0 };
            const topLeft = { x: p.x - size / 2, y: p.y - size / 2 };
            try {
                return canvas.grid.getSnappedPoint(topLeft, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX });
            } catch {
                return topLeft;
            }
        };
        const finish = (value) => {
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", key, true);
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            const p = snap();
            if (origin && feetBetween({ x: p.x + size / 2, y: p.y + size / 2 }, origin) > maxFeet) {
                ui.notifications?.warn(t("Notify.TooFar", { feet: maxFeet }));
                return;
            }
            finish(p);
        };
        const key = (event) => {
            if (event.key === "Escape") finish(null);
        };
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", key, true);
    });
}

/* -------------------------------------------- */
/*  Rolling an inline @Damage link               */
/* -------------------------------------------- */

/** Targets to record on the next message this client creates (for rolls made on someone's behalf) */
export const pendingTargets = { list: null, extra: null };

/**
 * Roll one @Damage[...] tag of an item the way clicking it on the item's chat card does, so the system adds the
 * same modifiers (junction dice, stance bonuses, item bonuses). Falls back to a plain roll.
 */
export async function rollInlineDamage({ message, item, raw, targets = null, extraFlags = null }) {
    if (!item || !raw) return null;
    const TE = foundry.applications?.ux?.TextEditor?.implementation ?? CONFIG.ux?.TextEditor ?? globalThis.TextEditor;
    pendingTargets.list = targets?.map((tok) => tok.uuid ?? tok) ?? (extraFlags ? [] : null);
    pendingTargets.extra = extraFlags;
    try {
        if (TE?.enrichHTML && TE._onClickInlineRoll && typeof document !== "undefined") {
            const html = await TE.enrichHTML(raw, { rollData: item.getRollData?.() ?? {}, relativeTo: item, async: true });
            const li = document.createElement("li");
            li.className = "chat-message";
            if (message?.id) li.dataset.messageId = message.id;
            const holder = document.createElement("div");
            holder.dataset.itemUuid = item.uuid;
            holder.innerHTML = html;
            li.append(holder);
            const anchor = li.querySelector("a.inline-roll");
            if (anchor) {
                await TE._onClickInlineRoll({ target: anchor, currentTarget: anchor, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} });
                return true;
            }
        }
        // Fallback: a plain damage roll flagged as coming from the item
        const RollClass = damageRollClass();
        const formula = parseDamageTag(raw.replace(/^@Damage\[/, "").replace(/\](?:\{[^}]*\})?$/, "")).formula;
        const roll = await new RollClass(formula, item.getRollData?.() ?? {}).evaluate();
        await roll.toMessage({
            speaker: ChatMessage.getSpeaker({ actor: item.actor }),
            flavor: item.name,
            flags: { pf2e: { origin: item.getOriginData?.() ?? { uuid: item.uuid, type: item.type }, context: { type: "damage-roll", sourceType: "save", options: [] } } },
        });
        return true;
    } catch (err) {
        warn(`Could not roll ${raw}`, err);
        return null;
    } finally {
        pendingTargets.list = null;
        pendingTargets.extra = null;
    }
}

/** Take `amount` off the instances of a roll that match `test(type)` (first matching instance first) */
export function subtractFrom(roll, test, amount) {
    if (!(amount > 0)) return roll;
    const instances = roll?.instances ?? [];
    const Pool = roll?.terms?.[0]?.constructor;
    const Instance = instances[0]?.constructor;
    const RollClass = roll?.constructor;
    if (!Pool?.fromRolls || !Instance?.fromData || !RollClass?.fromTerms) return roll;
    let left = amount;
    const out = instances.map((inst) => {
        const clone = Instance.fromData(inst.toJSON());
        if (left <= 0 || inst.persistent || !test(String(inst.type))) return clone;
        const take = Math.min(left, inst.total ?? 0);
        left -= take;
        if (!take) return clone;
        const sub = RollClass.fromTerms([Pool.fromRolls([clone])]).alter(1, -take);
        return sub.instances[0];
    });
    return RollClass.fromTerms([Pool.fromRolls(out)]);
}


/* -------------------------------------------- */
/*  Saves kept on the card that asked for them  */
/* -------------------------------------------- */

export const SPELL_MOD = "pf2e-spell-auto-apply";
/** Nuroch's General Automation: the save, target and area engine */
export const ENGINE = "nurochs-general-automations";

/** This module's and General Automation's saves stored on a card, by token id (Spell Automation's from older cards) */
export function storedSaves(message) {
    return { ...(message?.flags?.[SPELL_MOD]?.saves ?? {}), ...(message?.flags?.[ENGINE]?.saves ?? {}), ...(message?.flags?.[MOD]?.saves ?? {}) };
}

/** Roll a save without its own chat card; resolves to the stored form (Target Helper's save shape) */
export async function rollSaveQuietly({ token, statistic, dc, item, origin, secret = false, skipDialog = true, extraRollOptions = [] }) {
    const stat = token?.actor?.saves?.[statistic] ?? token?.actor?.getStatistic?.(statistic);
    if (!stat || typeof dc !== "number") return null;
    let captured = null;
    const roll = await stat.roll({
        dc: { value: dc },
        item,
        origin,
        token,
        skipDialog,
        extraRollOptions,
        createMessage: false,
        callback: (r, success, rollMessage) => {
            captured = { roll: r, success, flags: rollMessage?.flags?.pf2e ?? {} };
        },
    });
    const r = captured?.roll ?? roll;
    if (!r) return null;
    const ctx = captured?.flags?.context ?? {};
    const success = captured?.success ?? ctx.outcome ?? (typeof r.degreeOfSuccess === "number" ? DEGREES[r.degreeOfSuccess] : null);
    if (!success) return null;
    const die = r.dice?.[0]?.total ?? r.terms?.[0]?.total ?? 10;
    return {
        die: Math.min(20, Math.max(1, die)),
        dosAdjustments: ctx.dosAdjustments ?? {},
        modifiers: (captured?.flags?.modifiers ?? []).filter((m) => m.enabled).map((m) => ({ excluded: false, label: m.label, modifier: m.modifier, slug: m.slug ?? "unknown" })),
        notes: ctx.notes ?? [],
        private: !!secret,
        roll: typeof r.toJSON === "function" ? JSON.stringify(r.toJSON()) : null,
        significantModifiers: [],
        statistic,
        success,
        unadjustedOutcome: ctx.unadjustedOutcome ?? null,
        value: r.total ?? null,
    };
}

/* -------------------------------------------- */
/*  When a result changes: undo, then redo       */
/* -------------------------------------------- */

const itemsOfActor = (actor) => actor?.items?.contents ?? [...(actor?.items ?? [])];

/** What a creature has before something is applied to it */
export function takeSnapshot(actor) {
    const hp = actor?.system?.attributes?.hp ?? {};
    const conds = {};
    for (const c of actor?.itemTypes?.condition ?? []) conds[c.id] = c.value ?? c.system?.value?.value ?? null;
    return { ids: new Set(itemsOfActor(actor).map((i) => i.id)), conds, hp: Number(hp.value) || 0, temp: Number(hp.temp) || 0 };
}

/** What changed since the snapshot: new effects and conditions, raised conditions, HP lost */
export function snapshotDiff(actor, before) {
    const hp = actor?.system?.attributes?.hp ?? {};
    const created = itemsOfActor(actor).filter((i) => !before.ids.has(i.id) && ["effect", "condition"].includes(i.type)).map((i) => i.id);
    const raised = {};
    for (const c of actor?.itemTypes?.condition ?? []) {
        if (!before.ids.has(c.id)) continue;
        const now = c.value ?? c.system?.value?.value ?? null;
        if (now !== before.conds[c.id]) raised[c.id] = before.conds[c.id];
    }
    return {
        created,
        raised,
        hpLost: Math.max(0, before.hp - (Number(hp.value) || 0)),
        tempLost: Math.max(0, before.temp - (Number(hp.temp) || 0)),
    };
}

/** Add what was just applied to a record kept on `store` (a message or an actor) at flags.<MOD>.<path> */
export async function recordApplied(store, path, actor, before, extra = {}) {
    const diff = snapshotDiff(actor, before);
    const old = foundry.utils.getProperty(store, `flags.${MOD}.${path}`);
    const entry = old ? foundry.utils.deepClone(old) : { actor: actor.uuid, created: [], raised: {}, hpLost: 0, tempLost: 0, keys: [] };
    entry.created = [...new Set([...(entry.created ?? []), ...diff.created])];
    entry.raised ??= {};
    for (const [id, value] of Object.entries(diff.raised)) if (!(id in entry.raised)) entry.raised[id] = value;
    entry.hpLost = (entry.hpLost ?? 0) + diff.hpLost;
    entry.tempLost = (entry.tempLost ?? 0) + diff.tempLost;
    if (extra.keys) entry.keys = [...new Set([...(entry.keys ?? []), ...extra.keys])];
    for (const [k, v] of Object.entries(extra)) if (k !== "keys") entry[k] = v;
    try {
        await store.update({ [`flags.${MOD}.${path}`]: entry });
    } catch (err) {
        log("Could not record what was applied:", err?.message);
    }
    return entry;
}

/** The result changed: take back what the old one applied (its done keys are cleared on `group` so it can be redone) */
export async function undoApplied(store, path, entry, { actor = null, name = "", from = null, to = null, group = null } = {}) {
    if (!actor) {
        try {
            actor = fromUuidSync(entry.actor);
        } catch {
            actor = null;
        }
    }
    if (actor) {
        const live = new Set(itemsOfActor(actor).map((i) => i.id));
        const gone = (entry.created ?? []).filter((id) => live.has(id));
        if (gone.length) await actor.deleteEmbeddedDocuments("Item", gone).catch((err) => warn("Undo", err));
        for (const [id, value] of Object.entries(entry.raised ?? {})) {
            const condition = actor.items?.get?.(id);
            if (condition && typeof value === "number") await condition.update({ "system.value.value": value }).catch(() => null);
        }
        if (entry.hpLost || entry.tempLost) {
            const hp = actor.system?.attributes?.hp ?? {};
            await actor.update({
                "system.attributes.hp.value": Math.min(Number(hp.max) || Infinity, (Number(hp.value) || 0) + (entry.hpLost ?? 0)),
                "system.attributes.hp.temp": (Number(hp.temp) || 0) + (entry.tempLost ?? 0),
            }).catch((err) => warn("Undo", err));
        }
    }
    await store.update({ [`flags.${MOD}.${path}`]: null }).catch(() => null);
    if (group && entry.keys?.length) {
        const update = {};
        for (const key of entry.keys) {
            doneLocal.delete(`${group.id}|${key}`);
            update[`flags.${MOD}.done.${key}`] = false;
        }
        await group.update(update).catch(() => null);
    }
    const label = (d) => (d ? degreeLabel(d) : "?");
    await postNote(t("Chat.ResultChanged", { target: esc(name), from: esc(label(from)), to: esc(label(to)) }), { gmOnly: true }).catch(() => null);
}

/** Done keys currently set on a group card */
export function doneKeys(group) {
    return new Set(Object.entries(group?.flags?.[MOD]?.done ?? {}).filter(([, v]) => v).map(([k]) => k));
}

/* -------------------------------------------- */
/*  Recall Knowledge: which skills apply        */
/* -------------------------------------------- */

function recallSetting(key) {
    try {
        return game.settings.get(MOD, key) !== false;
    } catch {
        return true;
    }
}

/**
 * A Recall Knowledge DC some steps harder, on the creature's own scale (the system's: normal, hard, very hard,
 * incredibly hard, from where its rarity starts it). `entry` is { dc, progression }.
 */
export function harderDC(entry, steps = 0) {
    const dc = Number(entry?.dc);
    if (!Number.isFinite(dc)) return NaN;
    if (!steps) return dc;
    const scale = Array.isArray(entry?.progression) ? entry.progression.map(Number).filter(Number.isFinite) : [];
    if (scale.length) return scale[Math.min(steps, scale.length - 1)];
    return dc + [0, 2, 5, 10][Math.min(steps, 3)];
}

/** The skills Recall Knowledge uses when there's no creature to identify (the system's own list) */
export const RECALL_SKILLS = ["arcana", "crafting", "medicine", "nature", "occultism", "religion", "society"];

/**
 * The skills that can Recall Knowledge about this target: the skills its traits call for (an undead: Religion), or the
 * usual knowledge skills when it has none or there's no creature, plus the roller's Lores (the GM decides whether a
 * Lore fits). Never Athletics, Stealth and the like. { list: [{ slug, label, mod, lore }], best }
 */
export function recallSkillsFor(actor, target = null) {
    const identifying = target?.identificationDCs?.skills;
    const hasIdentifying = Array.isArray(identifying) && identifying.length > 0;
    const core = hasIdentifying ? identifying : RECALL_SKILLS;
    const skills = actor?.skills ?? {};
    const entry = (slug, s, lore, lessApplicable = false) => ({ slug, label: s.label ?? slug, mod: Number(s.mod ?? s.check?.mod ?? 0) || 0, lore, lessApplicable });
    const list = core.filter((slug) => skills[slug]).map((slug) => entry(slug, skills[slug], false));
    // the other knowledge skills, at a harder DC (their own setting)
    if (hasIdentifying && recallSetting("classRecallHarderSkills")) {
        for (const slug of RECALL_SKILLS) if (skills[slug] && !list.some((x) => x.slug === slug)) list.push(entry(slug, skills[slug], false, true));
    }
    for (const [slug, s] of Object.entries(skills)) if (s?.lore && !list.some((x) => x.slug === slug)) list.push(entry(slug, s, true));
    const best = list.filter((x) => !x.lore && !x.lessApplicable).sort((a, b) => b.mod - a.mod)[0]?.slug ?? list[0]?.slug ?? null;
    return { list, best };
}

const rt = (key, data) => (data ? game.i18n.format(`${MOD}.Recall.${key}`, data) : game.i18n.localize(`${MOD}.Recall.${key}`));
const RK_DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

/**
 * One skill's Recall Knowledge result for a d20 already rolled: its full modifier for this check (with the options a
 * Recall Knowledge check has, so feats and effects that change it still count) added to the die.
 * { slug, label, lore, die, value, dc, success, modifiers }
 */
function recallSkillResult(actor, entry, die, dc, targetActor) {
    const stat = actor?.skills?.[entry.slug];
    if (!stat) return null;
    const options = ["secret", "action:recall-knowledge", `action:recall-knowledge:${entry.slug}`];
    let check = stat.check ?? null;
    try {
        check = stat.withRollOptions?.({ extraRollOptions: options, target: targetActor ?? null })?.check ?? check;
    } catch {
        /* the plain statistic */
    }
    const mod = Number(check?.mod ?? stat.mod ?? stat.totalModifier) || 0;
    const value = die + mod;
    let success = null;
    if (Number.isFinite(dc)) {
        let degree = value >= dc + 10 ? 3 : value >= dc ? 2 : value <= dc - 10 ? 0 : 1;
        if (die === 20) degree = Math.min(3, degree + 1);
        else if (die === 1) degree = Math.max(0, degree - 1);
        success = RK_DEGREES[degree];
    }
    const modifiers = (check?.modifiers ?? []).filter((m) => m.enabled !== false && !m.ignored).map((m) => ({ label: m.label, modifier: m.modifier ?? m.value, type: m.type ?? null }));
    return { slug: entry.slug, label: entry.label, lore: entry.lore, lessApplicable: !!entry.lessApplicable, dc: Number.isFinite(dc) ? dc : null, success, die, value, mod, modifiers };
}

/** This character's Recall Knowledge attempts on this creature (kept on the creature): [{ n, skill, total, success, by }] */
export function recallHistoryOf(targetActor, roller) {
    const list = targetActor?.flags?.[MOD]?.recallHistory?.[roller?.id];
    return Array.isArray(list) ? list : [];
}

/** How many times this character has recalled knowledge about this creature */
export function recallCountOf(targetActor, roller) {
    return Math.max(recallHistoryOf(targetActor, roller).length, Number(targetActor?.flags?.[MOD]?.recallCount?.[roller?.id]) || 0);
}

/** GM: record one more attempt ({ skill, total, success, by }); resolves to its number */
onGM("pncaRecallCount", async ({ target, roller, entry = {} }) => {
    const doc = fromUuidSync(target);
    const targetActor = doc?.actor ?? doc;
    const who = fromUuidSync(roller);
    if (!targetActor?.setFlag || !who) return null;
    const n = recallCountOf(targetActor, who) + 1;
    const history = [...recallHistoryOf(targetActor, who), { n, skill: entry.skill ?? null, total: Number.isFinite(entry.total) ? entry.total : null, success: entry.success ?? null, by: entry.by ?? "roll" }];
    await targetActor.setFlag(MOD, `recallHistory.${who.id}`, history);
    await targetActor.setFlag(MOD, `recallCount.${who.id}`, n);
    return n;
});

/** GM: an ordinary Recall Knowledge roll at a creature counts too, with its skill, total and result */
export async function onRecallMessage(message) {
    const ctx = message?.flags?.pf2e?.context;
    if (!ctx || ctx.isReroll || ctx.type !== "skill-check" || !(ctx.options ?? []).includes("action:recall-knowledge")) return;
    if (message.flags?.[MOD]?.recall) return;
    const target = ctx.target?.token ?? null;
    const roller = message.actor;
    if (!target || !roller) return;
    const slug = (ctx.options ?? []).map((o) => o.match(/^action:recall-knowledge:([a-z0-9-]+)$/)?.[1]).find(Boolean) ?? ctx.domains?.find?.((d) => roller.skills?.[d]) ?? null;
    const skill = (slug && roller.skills?.[slug]?.label) ?? slug;
    await asGM({ action: "pncaRecallCount", target, roller: roller.uuid, entry: { skill, total: Number(message.rolls?.[0]?.total), success: ctx.outcome ?? null, by: "roll" } });
}

/**
 * The roller's feats, features and effects whose text mentions Recall Knowledge (Dubious Knowledge, Automatic
 * Knowledge, Thorough Reports, Monster Hunter…): [{ name, text }], text a plain excerpt for a hover
 */
export function recallFeatsOf(actor) {
    const items = [...(actor?.itemTypes?.feat ?? []), ...(actor?.itemTypes?.effect ?? []), ...(actor?.itemTypes?.action ?? [])];
    const out = [];
    for (const item of items) {
        const html = String(item.system?.description?.value ?? "");
        if (!/recall knowledge/i.test(html.replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1"))) continue;
        if (out.some((x) => x.name === item.name)) continue;
        const plain = html.replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, "$1").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        out.push({ name: item.name, text: plain.length > 400 ? `${plain.slice(0, 400)}…` : plain });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The card the GM sees: one row per skill in the shared list style (the Saves list's), the best identifying result
 * marked. Rows, not a table: the chat sidebar is narrow and themes restyle tables in chat.
 */
export function recallTableHtml({ actorName, targetName, rows, specificDc = null, die = null, attempt = null, history = [], feats = [], repeatSteps = 0 }) {
    const engine = globalThis.NurochEngine;
    const label = (d) => engine?.degreeLabel?.(d) ?? d;
    const rank = (r) => (r.success ? RK_DEGREES.indexOf(r.success) * 1000 : 0) + (Number(r.value) || 0);
    const best = [...rows].filter((r) => !r.lore && !r.lessApplicable).sort((a, b) => rank(b) - rank(a))[0] ?? null;
    const items = rows.map((r) => {
        const tip = engine?.breakdownHtml ? engine.breakdownHtml(r, { title: r.label, showDc: r.dc !== null }) : "";
        const chip = r.success ? `<span class="nga-chip nga-chip-${esc(r.success)}">${esc(label(r.success))}</span>` : `<span class="nga-save-quiet">${esc(rt("NoDc"))}</span>`;
        const loreTag = (r.lore && !/\blore\b/i.test(r.label) ? ` <span class="nga-save-quiet">${esc(rt("Lore"))}</span>` : "") + (r.lessApplicable ? ` <span class="pnca-recall-harder" data-tooltip="${esc(rt("LessHint"))}">${esc(rt("Less"))}</span>` : "");
        const bestTag = r === best ? ` <span class="pnca-recall-best-tag">${esc(rt("Best"))}</span>` : "";
        const sign = (n) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
        const detail = [Number.isFinite(r.mod) ? sign(r.mod) : `d20 ${Number(r.die) || "—"}`, r.dc !== null ? `DC ${r.dc}` : null].filter(Boolean).join(" · ");
        return `<li class="nga-save-row${r === best ? " pnca-recall-best" : ""}">
<div class="nga-save-line"><div class="nga-save-who"><strong class="nga-save-name">${esc(r.label)}${loreTag}</strong><div class="nga-save-tag">${chip}${bestTag}<span class="nga-save-quiet">${esc(detail)}</span></div></div><div class="nga-save-total"><span class="nga-total" tabindex="0" data-tooltip-html="${esc(tip)}" data-tooltip-direction="LEFT">${Number(r.value)}</span></div></div>
</li>`;
    }).join("");
    const meta = targetName ? rt("Meta", { name: actorName, target: targetName }) : actorName;
    // the die, and how many times this character has tried this creature (hard to miss)
    const attemptPill = attempt ? `<span class="pnca-recall-attempt${attempt > 1 ? " repeat" : ""}" data-tooltip="${esc(rt("AttemptHint"))}">${esc(rt("Attempt", { n: attempt }))}</span>` : "";
    const dieLine = Number.isFinite(die)
        ? `<div class="pnca-recall-die"><span>${esc(rt("OneDie"))}</span> <strong class="pnca-recall-d20${die === 20 ? " nat20" : die === 1 ? " nat1" : ""}">${die}</strong>${attemptPill}</div>`
        : attemptPill ? `<div class="pnca-recall-die">${attemptPill}</div>` : "";
    // a very specific Lore's DC, up top where it's seen (the rows use the easier, unspecific Lore DC)
    const loreLine = Number.isFinite(specificDc) && rows.some((r) => r.lore) ? `<div class="pnca-recall-lore">${esc(rt("LoreLine", { dc: specificDc }))}</div>` : "";
    // a repeat attempt: every DC here is that many steps harder
    const repeatLine = repeatSteps > 0 ? `<div class="pnca-recall-lore pnca-recall-repeat">${esc(rt(repeatSteps === 1 ? "RepeatOne" : "RepeatMany", { n: repeatSteps }))}</div>` : "";
    // earlier attempts on this creature, with how each went
    const earlier = history.length
        ? `<div class="pnca-recall-history"><div class="pnca-recall-label">${esc(rt("Earlier"))}</div><ul>${history
              .map((h) => `<li><span class="pnca-recall-n">#${Number(h.n) || "?"}</span> ${esc(h.skill ?? rt("UnknownSkill"))}${Number.isFinite(h.total) ? ` <strong>${h.total}</strong>` : ""} ${h.success ? `<span class="nga-chip nga-chip-${esc(h.success)}">${esc(label(h.success))}</span>` : `<span class="nga-save-quiet">${esc(rt("NoResult"))}</span>`}${h.by === "card" ? "" : ` <span class="nga-save-quiet">${esc(rt("ByRoll"))}</span>`}</li>`)
              .join("")}</ul></div>`
        : "";
    // what the character has that could change this (the GM judges)
    const featLine = feats.length
        ? `<div class="pnca-recall-feats"><div class="pnca-recall-label">${esc(rt("Feats"))}</div>${feats.map((f) => `<span class="pnca-recall-feat" data-tooltip="${esc(f.text)}">${esc(f.name)}</span>`).join("")}</div>`
        : "";
    return `<section class="nga-saves pnca-recall-card"><header class="nga-saves-head"><h3>${esc(rt("Heading"))}</h3><span class="nga-saves-meta">${esc(meta)}</span><span class="nga-head-tools"><span class="nga-secret-badge"><i class="fa-solid fa-eye-slash"></i> ${esc(rt("GmOnly"))}</span></span></header>
${dieLine}${repeatLine}${loreLine}<ul class="nga-saves-list">${items}</ul>${featLine}${earlier}
<p class="nga-saves-extra-note">${esc(rt("Foot"))}</p></section>`;
}

/**
 * Recall Knowledge with every skill that applies (the skills that identify the creature, and the roller's Lores),
 * rolled in secret, on one table only the GM sees: the best identifying result is marked, and the GM picks what the
 * creature learns (a Lore counts if it fits). Identifying skills use the system's DC for the creature, Lores the
 * easier Lore DC (a very specific Lore is easier still: the foot says by how much). With no creature, the usual
 * knowledge skills and the Lores, with no DC. The roller's player gets a note that the GM has the results, and the
 * best identifying result goes through the rules for Recall Knowledge (Monster Hunter…).
 */
export async function recallAll(actor, target = null) {
    const targetActor = target?.actor ?? null;
    const { list } = recallSkillsFor(actor, targetActor);
    if (!list.length) return null;
    const ids = targetActor?.identificationDCs ?? null;
    // each earlier attempt on this creature makes the next one a step harder (its own setting)
    const earlier = target ? recallCountOf(targetActor, actor) : 0;
    const repeatSteps = recallSetting("classRecallRepeatDc") ? earlier : 0;
    const standard = harderDC(ids?.standard, repeatSteps);
    const lessDc = harderDC(ids?.standard, repeatSteps + 1);
    const loreDc = harderDC(ids?.lore?.[0], repeatSteps);
    const specificDc = harderDC(ids?.lore?.[1], repeatSteps);
    // one d20 for the check; each skill adds its own modifier to it
    const d20 = await new Roll("1d20").evaluate();
    const die = Number(d20.total) || Number(d20.dice?.[0]?.total) || 1;
    const rows = [];
    for (const entry of list) {
        const dc = !targetActor ? NaN : entry.lore ? loreDc : entry.lessApplicable ? lessDc : standard;
        const row = recallSkillResult(actor, entry, die, dc, targetActor);
        if (row) rows.push(row);
    }
    if (!rows.length) return null;
    // the die goes to the GM's screen only (a secret check), with Dice So Nice when it's on
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);
    try {
        await game.dice3d?.showForRoll?.(d20, game.user, true, gmIds, !game.user.isGM);
    } catch {
        /* no 3D dice */
    }
    const history = target ? recallHistoryOf(targetActor, actor) : [];
    const top = [...rows].filter((r) => !r.lore && !r.lessApplicable).sort((a, b) => (RK_DEGREES.indexOf(b.success) - RK_DEGREES.indexOf(a.success)) || (b.value - a.value))[0] ?? rows[0];
    const entry = { skill: top?.label ?? null, total: top?.value ?? null, success: top?.success ?? null, by: "card" };
    const attempt = target ? Number(await asGM({ action: "pncaRecallCount", target: target.uuid, roller: actor.uuid, entry }).catch(() => null)) || recallCountOf(targetActor, actor) + 1 : null;
    const feats = recallFeatsOf(actor);

    const gms = gmIds;
    const card = await ChatMessage.create({
        speaker: ChatMessage.getSpeaker?.({ actor }) ?? {},
        content: recallTableHtml({ actorName: actor.name, targetName: target?.name ?? null, rows, specificDc, die, attempt, history, feats, repeatSteps }),
        whisper: gms,
        flags: { [MOD]: { recall: { actor: actor.uuid, target: target?.uuid ?? null, rows, die, attempt }, display: true } },
    });
    // the player knows they rolled, not how it went
    const owners = game.users.filter((u) => !u.isGM && actor.testUserPermission?.(u, "OWNER")).map((u) => u.id);
    if (owners.length) {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker?.({ actor }) ?? {},
            content: `<div class="pnca-note"><p>${esc(target ? rt("PlayerNote", { name: actor.name, target: target.name, n: rows.length }) : rt("PlayerNoteAny", { name: actor.name, n: rows.length }))}</p></div>`,
            whisper: [...new Set([...owners, ...gms])],
            flags: { [MOD]: { display: true } },
        });
    }
    const best = rows.filter((r) => !r.lore && r.success).sort((a, b) => RK_DEGREES.indexOf(b.success) - RK_DEGREES.indexOf(a.success))[0];
    if (best && target) await asGM({ action: "pncaRecallRules", actor: actor.uuid, token: (actor.getActiveTokens?.(true, true)?.[0])?.uuid ?? null, target: target.uuid, degree: best.success }).catch(() => null);
    return { card, rows };
}

/** GM: the rules that follow Recall Knowledge (Monster Hunter, Known Weaknesses…), for the best result */
onGM("pncaRecallRules", async ({ actor, token, target, degree }) => {
    const run = game.modules.get("nurochs-general-automations")?.api?.rules?.run;
    if (!run) return false;
    const self = fromUuidSync(actor);
    const otherToken = fromUuidSync(target);
    if (!self) return false;
    await run("check", { self, selfToken: token ? fromUuidSync(token) : null, other: otherToken?.actor ?? null, otherToken, degree, names: ["recall-knowledge"] });
    return true;
});
