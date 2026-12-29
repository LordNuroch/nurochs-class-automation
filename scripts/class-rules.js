/**
 * Class features and feats as built-in rules, run by General Automations' rule engine (they're listed in its rule
 * editor, where each can be turned off). Each rule says when it runs; the work is done here.
 *
 * - Aura of Courage: your frightened is 1 lower; allies in your aura lose 1 frightened at the end of your turn.
 * - Rage: the temporary Hit Points (level + Constitution), once per Rage Temporary Hit Points Immunity.
 * - Devoted Guardian: the adjacent ally gets +1 AC (+2 with a tower shield) until your shield goes down.
 * - Agonizing Rebuke: a creature you Demoralize takes mental damage at the start of its turns while frightened,
 *   within 30 feet, for up to 1 minute.
 * - Monster Hunter and Known Weaknesses: a critical success to Recall Knowledge gives you and your allies +1 to the
 *   next attack against that creature.
 * - Panache ends after a finisher; Martial Performance extends Courageous Anthem when your Strike deals damage.
 * - Shared Prey and Warden's Boon: your Hunt Prey for an ally.
 * - Invented Vulnerability: the weakness, of the type you pick.
 * - Transfusion and Blood Shield: spend sanguimancy Hit Points for fast healing or a blood shield.
 * - Fuse Stance: both stances' effects at once.
 */

import { MOD, warn } from "./core.js";

const GEN = "nurochs-general-automations";
const gen = () => game.modules.get(GEN)?.api ?? null;
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Rules.${key}`, data) : game.i18n.localize(`${MOD}.Rules.${key}`));
const tokenOf = (actor) => actor?.getActiveTokens?.(false, true)?.[0] ?? null;

function distance(a, b) {
    try {
        return a?.object?.distanceTo?.(b?.object) ?? Infinity;
    } catch {
        return Infinity;
    }
}

async function apply(ctx, actor, token, text, name) {
    const api = gen();
    if (!api?.results?.apply) return null;
    return api.results.apply({ item: { name, img: ctx.item?.img }, degree: "success", side: "check", self: ctx.self, selfToken: ctx.selfToken, other: actor, otherToken: token, html: `<p><strong>Success</strong> ${text}</p>`, record: ctx.record });
}

async function effectOn(actor, data) {
    const [made] = (await actor.createEmbeddedDocuments("Item", [{ type: "effect", img: "icons/svg/aura.svg", ...data, system: { tokenIcon: { show: true }, rules: [], ...(data.system ?? {}) } }]).catch((err) => warn("Effect", err))) ?? [];
    return made ?? null;
}

/** Ask the owner of an actor (through General's query) */
async function ask(actor, data) {
    const util = gen()?.ask;
    if (util) return util(actor, data);
    return null;
}

const RULES = [
    {
        slug: "aura-of-courage-self", name: "Aura of Courage", trigger: "itemAdded", match: "frightened", who: "self", predicate: ["feat:aura-of-courage"], action: "fn",
        fn: async ({ actor }) => {
            const c = actor.itemTypes?.condition?.find((x) => x.slug === "frightened");
            if (c) await actor.decreaseCondition("frightened");
        },
    },
    {
        slug: "aura-of-courage-allies", name: "Aura of Courage", trigger: "turnEnd", match: "aura-of-courage", who: "allies", range: 15, action: "fn",
        fn: async ({ actor }) => {
            if (actor.hasCondition?.("frightened")) await actor.decreaseCondition("frightened");
        },
    },
    {
        slug: "rage-temp-hp", name: "Rage", trigger: "selfEffect", match: "rage", who: "self", predicate: ["class:barbarian"], action: "fn",
        fn: async ({ actor, item }) => {
            const html = item?.system?.description?.value ?? "";
            const link = html.match(/@UUID\[([^\]]*Rage Temporary Hit Points Immunity[^\]]*)\]/i)?.[1] ?? null;
            if ((actor.itemTypes?.effect ?? []).some((e) => /Rage Temporary Hit Points Immunity/i.test(e.name))) return;
            const amount = (actor.level ?? 0) + (actor.system?.abilities?.con?.mod ?? 0);
            if (amount > (actor.system?.attributes?.hp?.temp ?? 0)) await actor.update({ "system.attributes.hp.temp": amount });
            const doc = link ? await fromUuid(link).catch(() => null) : null;
            if (doc) {
                const source = doc.toObject();
                source._stats = { ...(source._stats ?? {}), compendiumSource: doc.uuid };
                await actor.createEmbeddedDocuments("Item", [source]).catch(() => {});
            }
        },
    },
    { slug: "devoted-guardian", name: "Devoted Guardian", trigger: "used", match: "devoted-guardian", who: "target", action: "text", text: "The target gains a +1 circumstance bonus to AC until the start of your next turn." },
    {
        slug: "agonizing-rebuke", name: "Agonizing Rebuke", trigger: "check", match: "demoralize", results: ["success", "criticalSuccess"], who: "target", predicate: ["feat:agonizing-rebuke"], action: "fn",
        fn: async ({ actor, self, selfToken }) => {
            const rank = self.skills?.intimidation?.rank ?? 0;
            const dice = rank >= 4 ? 3 : rank >= 3 ? 2 : 1;
            await effectOn(actor, {
                name: t("AgonizingRebuke"),
                system: { description: { value: `<p>${esc(t("AgonizingRebukeText", { dice }))}</p>` }, duration: { value: 1, unit: "minutes", expiry: "turn-start", sustained: false } },
                flags: { [GEN]: { whileCondition: "frightened" }, [MOD]: { agonizing: { dice, by: self.uuid, token: selfToken?.uuid ?? null } } },
            });
        },
    },
    {
        slug: "agonizing-rebuke-damage", name: "Agonizing Rebuke", trigger: "turnStart", match: "Agonizing Rebuke", who: "self", action: "fn",
        fn: async (ctx) => {
            const { actor, token } = ctx;
            const effect = (actor.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.agonizing);
            const data = effect?.flags?.[MOD]?.agonizing;
            if (!data) return;
            const by = await fromUuid(data.by).catch(() => null);
            const byToken = data.token ? fromUuidSync(data.token) : tokenOf(by);
            if (!by || distance(byToken, token) > 30) return;
            await apply({ ...ctx, self: by, selfToken: byToken }, actor, token, `The target takes @Damage[(${data.dice}d4)[mental]].`, t("AgonizingRebuke"));
        },
    },
    ...["monster-hunter", "known-weaknesses"].map((feat) => ({
        slug: feat, name: feat === "monster-hunter" ? "Monster Hunter" : "Known Weaknesses", trigger: "check", match: "recall-knowledge", results: ["criticalSuccess"], who: feat === "monster-hunter" ? "self" : "party", predicate: [`feat:${feat}`], action: "fn",
        fn: async ({ actor, other, otherToken, rule }) => {
            if (!otherToken?.uuid) return;
            await effectOn(actor, {
                name: t("WeakSpot", { name: other?.name ?? "" }),
                system: {
                    description: { value: `<p>${esc(t("WeakSpotText", { feat: rule.name }))}</p>` },
                    duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
                    rules: [{ key: "TokenMark", slug: "nga-weak-spot", uuid: otherToken.uuid }, { key: "FlatModifier", selector: "attack-roll", type: "circumstance", value: 1, removeAfterRoll: true, predicate: ["target:mark:nga-weak-spot"] }],
                },
            });
        },
    })),
    { slug: "panache-finisher", name: "Panache (finisher)", trigger: "used", match: "trait:finisher", who: "self", action: "removeEffect", value: "Effect: Panache" },
    {
        slug: "martial-performance", name: "Martial Performance", trigger: "hit", match: "*", who: "self", predicate: ["feat:martial-performance"], action: "fn",
        fn: async ({ actor }) => {
            const anthem = (actor.itemTypes?.effect ?? []).find((e) => /Courageous Anthem/i.test(e.name) && !e.flags?.[MOD]?.extended);
            if (!anthem) return;
            const d = anthem.system?.duration ?? {};
            if (d.unit !== "rounds") return;
            await anthem.update({ "system.duration.value": (d.value ?? 1) + 1, [`flags.${MOD}.extended`]: true }).catch(() => {});
        },
    },
    {
        slug: "shared-prey", name: "Shared Prey", trigger: "selfEffect", match: "hunt-prey", who: "self", predicate: ["feat:shared-prey"], action: "fn",
        fn: async ({ actor, selfToken }) => sharePrey(actor, selfToken, null),
    },
    {
        slug: "wardens-boon", name: "Warden's Boon", trigger: "used", match: "wardens-boon", who: "target", action: "fn",
        fn: async ({ self, selfToken, actor }) => sharePrey(self, selfToken, actor, true),
    },
    {
        slug: "invented-vulnerability", name: "Invented Vulnerability", trigger: "check", match: "invented-vulnerability", results: ["success", "criticalSuccess"], who: "target", action: "fn",
        fn: async ({ self, actor, degree, item }) => {
            const text = (item?.system?.description?.value ?? "").replace(/<[^>]+>/g, " ");
            const part = text.split(degree === "criticalSuccess" ? /Critical Success/ : /\bSuccess\b/)[1] ?? "";
            const m = part.match(/equal to (\d+) \+ half your level/i);
            const value = (m ? Number(m[1]) : degree === "criticalSuccess" ? 3 : 1) + Math.floor((self.level ?? 0) / 2);
            const type = (await ask(self, { kind: "ngaPickOne", title: t("PickDamageType"), options: ["bludgeoning", "piercing", "slashing"].map((x) => ({ value: x, label: game.i18n.localize(CONFIG.PF2E?.damageTypes?.[x] ?? x) })) })) ?? "slashing";
            await effectOn(actor, { name: `${t("InventedVulnerability")}: ${type}`, system: { duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [{ key: "Weakness", type, value }] } });
        },
    },
    {
        slug: "transfusion", name: "Transfusion", trigger: "used", match: "transfusion", who: "target", action: "fn",
        fn: async ({ self, actor }) => {
            const spent = Number(await ask(self, { kind: "ngaPickOne", title: t("SanguimancyHP"), options: [5, 10, 15, 20, 25, 30, 35, 40].map((v) => ({ value: v, label: `${v} HP → ${t("FastHealing", { n: v / 5 })}` })) })) || 0;
            if (!spent) return;
            await self.update({ "system.attributes.hp.value": Math.max(0, (self.system.attributes.hp.value ?? 0) - spent) });
            await effectOn(actor, { name: `${t("Transfusion")} (${spent / 5})`, system: { duration: { value: 5, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [{ key: "FastHealing", value: Math.min(8, spent / 5) }] } });
        },
    },
    {
        slug: "blood-shield", name: "Blood Shield", trigger: "used", match: "blood-shield", who: "self", action: "fn",
        fn: async ({ actor }) => {
            const spent = Number(await ask(actor, { kind: "ngaPickOne", title: t("SanguimancyHP"), options: [1, 2, 3, 5, 10, 15, 20].map((v) => ({ value: v, label: `${v} HP → +${v >= 10 ? 2 : 1} AC, ${t("Hardness", { n: v * 4 })}` })) })) || 0;
            if (!spent) return;
            await actor.update({ "system.attributes.hp.value": Math.max(0, (actor.system.attributes.hp.value ?? 0) - spent) });
            await effectOn(actor, { name: `${t("BloodShield")} (${t("Hardness", { n: spent * 4 })})`, system: { description: { value: `<p>${esc(t("BloodShieldText", { n: spent * 4 }))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [{ key: "FlatModifier", selector: "ac", type: "circumstance", value: spent >= 10 ? 2 : 1 }] } });
        },
    },
    {
        slug: "fuse-stance", name: "Fuse Stance", trigger: "used", match: "fuse-stance", who: "self", action: "fn",
        fn: async ({ actor, item }) => {
            const stances = [...(actor.itemTypes?.action ?? []), ...(actor.itemTypes?.feat ?? [])].filter((i) => (i.system?.traits?.value ?? []).includes("stance") && i.system?.selfEffect?.uuid && i !== item);
            let pair = item?.getFlag?.(MOD, "fused") ?? null;
            if (!Array.isArray(pair) || pair.length !== 2) {
                pair = await ask(actor, { kind: "ngaPickTwo", title: t("FuseStance"), options: stances.map((s) => ({ value: s.id, label: s.name })) });
                if (!Array.isArray(pair) || pair.length !== 2) return;
                await item?.setFlag?.(MOD, "fused", pair).catch(() => {});
            }
            for (const id of pair) {
                const stance = actor.items.get(id);
                const doc = stance ? await fromUuid(stance.system.selfEffect.uuid).catch(() => null) : null;
                if (!doc) continue;
                const source = doc.toObject();
                source._stats = { ...(source._stats ?? {}), compendiumSource: doc.uuid };
                await actor.createEmbeddedDocuments("Item", [source]).catch(() => {});
            }
        },
    },
];

/** Your Hunt Prey's effect, for an ally too */
async function sharePrey(actor, token, ally, untilTheirTurn = false) {
    let hunt = null;
    // the Hunt Prey effect goes on from the user's client: give it a moment
    for (let i = 0; i < 10 && !hunt; i++) {
        hunt = (actor.itemTypes?.effect ?? []).filter((e) => /Hunt Prey/i.test(e.name)).at(-1) ?? null;
        if (!hunt) await new Promise((r) => setTimeout(r, 200));
    }
    if (!hunt) return;
    let target = ally;
    if (!target) {
        const allies = (game.actors?.party?.members ?? []).filter((a) => a !== actor);
        const picked = await ask(actor, { kind: "ngaPickOne", title: t("SharedPrey"), options: allies.map((a) => ({ value: a.uuid, label: a.name })) });
        target = picked ? await fromUuid(picked).catch(() => null) : null;
    }
    if (!target) return;
    const source = hunt.toObject();
    delete source._id;
    if (untilTheirTurn) source.system.duration = { value: 1, unit: "rounds", expiry: "turn-end", sustained: false };
    source.system.context = { ...(source.system.context ?? {}), origin: { ...(source.system.context?.origin ?? {}), actor: actor.uuid, token: token?.uuid ?? null } };
    await target.createEmbeddedDocuments("Item", [source]).catch((err) => warn("Shared Prey", err));
}

/** Which class each rule belongs to (its "Class:" switch); none: always on (ancestry and archetype feats) */
const RULE_CLASS = {
    "aura-of-courage": ["champion"], "rage": ["barbarian"], "devoted-guardian": ["champion", "fighter"], "monster-hunter": ["ranger"],
    "known-weaknesses": ["investigator"], "panache-finisher": ["swashbuckler"], "martial-performance": ["bard"], "shared-prey": ["ranger"],
    "wardens-boon": ["ranger"], "invented-vulnerability": ["inventor"], "fuse-stance": ["monk"],
};
const classesOf = (slug) => Object.entries(RULE_CLASS).find(([prefix]) => slug === prefix || slug.startsWith(`${prefix}-`))?.[1] ?? null;
const allowed = (slug, classOn) => {
    const list = classesOf(slug);
    return !list || !classOn || list.some((c) => classOn(c));
};

/** The feature slugs General Automations should treat as automated, for the classes switched on */
export function activeSlugs(classOn) {
    const slugs = ["aura-of-courage", "devoted-guardian", "rage", "agonizing-rebuke", "monster-hunter", "known-weaknesses", "shared-prey", "wardens-boon", "martial-performance", "invented-vulnerability", "transfusion", "blood-shield", "fuse-stance"];
    return slugs.filter((slug) => allowed(slug, classOn));
}

export function register(classOn = null) {
    const api = gen();
    api?.rules?.register?.(MOD, RULES.filter((rule) => allowed(rule.slug, classOn)));
}
