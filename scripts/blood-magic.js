/**
 * Sorcerer blood magic, for every bloodline, read from the bloodline's own text. When a sorcerer casts one of their
 * bloodline's spells (its focus spells or granted spells), they're asked which of the two blood magic options they
 * want ("Either a target takes a −1 status penalty to Will saves for 1 round, or you gain a +2 status bonus…"), and
 * it's applied: to the spell's target, or to the sorcerer. "Per spell rank" uses the rank it was cast at.
 */

import { MOD, warn } from "./core.js";

const GEN = "nurochs-general-automations";
const gen = () => game.modules.get(GEN)?.api ?? null;
const t = (key, data) => (data ? game.i18n.format(`${MOD}.BloodMagic.${key}`, data) : game.i18n.localize(`${MOD}.BloodMagic.${key}`));
const done = new Set();

/** The sorcerer's bloodline feature, its blood magic text and its spells */
export function bloodlineOf(actor) {
    const feature = (actor?.itemTypes?.feat ?? []).find((f) => /^Bloodline:/i.test(f.name) && /Blood Magic/i.test(f.system?.description?.value ?? ""));
    if (!feature) return null;
    const html = String(feature.system.description.value);
    const spells = new Set([...html.matchAll(/@UUID\[[^\]]*spells-srd\.Item\.([^\]]+)\](?:\{([^}]*)\})?/gi)].map((m) => (m[2] ?? m[1]).toLowerCase()));
    // the blood magic heading ("Blood Magic—Eerie Veil") and the paragraph with its text
    const heading = [...html.matchAll(/Blood Magic(?:\s*[—–-][^<]*)?<\/(?:strong|h\d|em)>/gi)].at(-1);
    let text = "";
    if (heading) {
        const rest = html.slice(heading.index + heading[0].length);
        text = rest.split(/<\/p>/i)[0] || rest.split(/<\/p>/i)[1] || "";
        if (!text.replace(/<[^>]+>/g, "").trim()) text = rest.split(/<\/p>/i)[1] ?? "";
    }
    const links = [...text.matchAll(/@UUID\[([^\]]*effects?\.[^\]]*)\]/gi)].map((m) => m[1]);
    text = text.replace(/@UUID\[[^\]]*?([^.\]]+)\](?:\{([^}]*)\})?/g, (_, last, label) => label ?? last).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return { feature, spells, text, links };
}

/** The options: "Either X, or Y", "either granting X or imposing Y", "your choice of either X or Y", or just one */
export function optionsOf(text) {
    const sentences = text.split(/(?<=\.)\s+/);
    const either = sentences.filter((x) => /\beither\b/i.test(x) && !/\bcan either\b/i.test(x)).at(-1);
    if (either) {
        const body = either.replace(/^.*?\beither\s+/i, "");
        const parts = body.split(/,?\s+or\s+(?=(?:a |an |one |to |you |imposing |granting |have |the |\+|-|–))/i);
        if (parts.length >= 2) {
            const lead = either.match(/^(.*?)\beither\b/i)?.[1] ?? "";
            const who = /\byou or one target\b/i.test(lead) ? "either" : null;
            return parts.slice(0, 2).map((p) => ({ text: p.replace(/\s*\([^)]*\)\s*/g, " ").replace(/[;.].*$/, "").trim(), who, tail: either }));
        }
    }
    const first = sentences.find((x) => /\bstatus (?:bonus|penalty)|\bdamage\b|\btemporary hit points|\bconceal/i.test(x)) ?? sentences[0] ?? "";
    return [{ text: first.replace(/\s*\([^)]*\)\s*/g, " ").trim(), who: /\byou or one target\b/i.test(first) ? "either" : null, tail: first }];
}

/** One option as text the reader applies, ranks filled in, and who it's for ("self" or "target") */
export function optionText(option, rank, { tail = "" } = {}) {
    let s = String(option.text ?? option);
    s = s.replace(/\b(\d+)\s+([a-z]+ )?damage per spell rank\b/gi, (_, n, type) => `${Number(n) * rank} ${type ?? ""}damage`)
        .replace(/\b([a-z]+ )?damage equal to the spell's rank\b/gi, (_, type) => `${rank} ${type ?? ""}damage`)
        .replace(/\bequal to the spell's rank\b/gi, `equal to ${rank}`);
    const duration = (option.tail ?? tail).match(/\bfor \d+ rounds?\b|\buntil the (?:start|end) of your next turn\b/i)?.[0];
    let to = /^(?:you\b|granting you|gain|have either you)/i.test(s) ? "self" : /\b(?:a |one |one target's |the )?target\b|\bimposing\b/i.test(s) ? "target" : "self";
    if (option.who === "either") to = "either";
    s = s.replace(/^granting (?:you )?/i, "You gain ").replace(/^imposing (?:a |an )?/i, "The target takes a ").replace(/ on one target's /i, " to ")
        .replace(/^you can become\b/i, "You become").replace(/^you\s+/i, "You ").replace(/^gain\b/i, "You gain").replace(/^(?:an? [+-–]\d)/i, (m) => `You gain ${m}`);
    s = s.replace(/^(?:one |a |1 )?target\b/i, "The target").replace(/^have (?:either )?(?:you or )?a target of the spell (?:gain|take)/i, (m) => (/take/i.test(m) ? "The target takes" : "You gain"));
    if (to === "self") s = s.replace(/^The target (?:takes|gains)/i, "You gain");
    if (duration && !/\bfor \d+ round|\buntil the/i.test(s) && !/\bdamage\b/i.test(s)) s = `${s} ${duration}`;
    return { text: /[.!]$/.test(s) ? s : `${s}.`, to };
}

/** The caster's client: a spell was cast */
export async function onCast(message) {
    if (done.has(message.id) || message.flags?.pf2e?.context?.type !== "spell-cast") return;
    done.add(message.id);
    const actor = message.actor;
    const spell = message.item;
    if (!actor?.isOwner || !spell || game.settings.get(MOD, "bloodMagic") === false) return;
    if (message.flags?.[GEN]?.lost) return;
    const blood = bloodlineOf(actor);
    if (!blood || !blood.spells.has(spell.name.toLowerCase())) return;
    const options = optionsOf(blood.text).map((o) => optionText(o, spell.rank ?? message.flags?.pf2e?.casting?.castRank ?? spell.system?.level?.value ?? 1));
    const targets = [...(game.user.targets ?? [])].map((tk) => tk.document).filter((d) => d?.actor && d.actor !== actor);
    const pick = await foundry.applications.api.DialogV2.wait({
        window: { title: t("Title", { name: blood.feature.name.replace(/^Bloodline:\s*/i, "") }) },
        content: `<p>${t("Prompt", { spell: spell.name })}</p>`,
        buttons: [...options.map((o, i) => ({ action: `o${i}`, label: o.text.slice(0, 120), default: i === 0, callback: () => i })), { action: "none", label: t("None"), callback: () => null }],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (typeof pick !== "number") return;
    const chosen = options[pick];
    let toSelf = chosen.to === "self";
    if (chosen.to === "either") {
        toSelf = !targets.length || (await foundry.applications.api.DialogV2.confirm({ window: { title: t("Who") }, content: `<p>${t("WhoPrompt", { target: targets[0].name })}</p>`, yes: { label: t("Me") }, no: { label: targets[0].name }, rejectClose: false }).catch(() => true));
    }
    const text = toSelf ? chosen.text.replace(/^The target (?:takes|gains)/i, "You gain") : chosen.text.replace(/^You gain/i, "The target gains");
    const recipients = toSelf ? [message.token ?? actor.getActiveTokens?.(false, true)?.[0]] : targets.slice(0, 1);
    if (!recipients.length || !recipients[0]) return ui.notifications?.info(t("NoTarget"));
    await gen()?.applyAsGM?.({ itemName: `${blood.feature.name}: ${t("BloodMagic")}`, img: blood.feature.img, self: actor.uuid, selfToken: message.token?.uuid ?? null, other: recipients[0].uuid, text }).catch((err) => warn("Blood magic", err));
}
