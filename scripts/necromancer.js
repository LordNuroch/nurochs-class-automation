/**
 * Necromancer: thralls.
 * Create Thrall (and the other spells that create thralls) work like summon spells: choose, place, the GM creates them.
 * Token art follows the caster's Grim Fascination. Destroyed thralls trigger Blood and Flesh; a thrall's space is
 * difficult terrain and creatures that end their move there push the thrall aside.
 */

import { MOD, TOOLBELT, setting, t, log, warn, isActiveGM, esc, stripTags, rawDescription, onGM, asGM, NUMBER_WORDS } from "./core.js";

/** Thralls made by PF2e Nuroch's Spell Automation before this moved here */
const LEGACY = "pf2e-spell-auto-apply";

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

export function spellOf(message) {
    const item = message?.item;
    if (item?.isOfType?.("spell")) return item;
    if (item?.isOfType?.("consumable")) return item.embeddedSpell ?? null;
    return null;
}

/**
 * A spell card from actually casting a spell. The system only adds context { type: "spell-cast" } when the spell has
 * a defense; spells like Create Thrall have none, so also accept the "cast a spell" roll option.
 */
export function isSpellCastMessage(message) {
    const ctx = message?.flags?.pf2e?.context ?? null;
    if (ctx?.type === "spell-cast") return true;
    if (ctx || (message?.rolls?.length ?? 0) > 0) return false;
    const origin = message?.flags?.pf2e?.origin ?? null;
    return origin?.type === "spell" && (origin.rollOptions ?? []).includes("origin:action:slug:cast-a-spell");
}

/** The spell's main text: everything before the first divider or degree-of-success header */
function introOf(html) {
    const header = html.search(/<p>\s*<strong>\s*(critical success|success|failure|critical failure|heightened)/i);
    const hr = html.search(/<hr/i);
    const ends = [header, hr].filter((n) => n >= 0);
    return html.slice(0, ends.length ? Math.min(...ends) : html.length);
}

/** "1 minute", "sustained up to 1 minute", "10 minutes"… → an effect duration */
export function spellDurationOf(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    const m = text.match(/(\d+)\s*(round|minute|hour|day)s?/);
    if (!m) return null;
    const unit = { round: "rounds", minute: "minutes", hour: "hours", day: "days" }[m[2]];
    return { value: Number(m[1]), unit, expiry: "turn-start", sustained: false };
}

const SUMMON_FOLDER = "Summoned Creatures";

async function summonFolder() {
    const existing = game.folders.find((f) => f.type === "Actor" && f.name === SUMMON_FOLDER);
    if (existing) return existing;
    return foundry.documents.Folder.implementation.create({ name: SUMMON_FOLDER, type: "Actor" });
}

/** Click a square on the map; a preview of the token follows the cursor. Right-click or Escape cancels */
export function pickLocation({ img, squares = 1 }) {
    if (!canvas?.ready) return Promise.resolve(null);
    return new Promise((resolve) => {
        const size = canvas.grid.size * squares;
        let preview = null;
        try {
            preview = globalThis.PIXI?.Sprite?.from?.(img) ?? null;
            if (preview) {
                preview.width = size;
                preview.height = size;
                preview.alpha = 0.6;
                (canvas.interface ?? canvas.stage).addChild(preview);
            }
        } catch {
            preview = null;
        }
        const snap = () => {
            const p = canvas.mousePosition ?? { x: 0, y: 0 };
            const topLeft = { x: p.x - size / 2, y: p.y - size / 2 };
            try {
                return canvas.grid.getSnappedPoint(topLeft, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX });
            } catch {
                return topLeft;
            }
        };
        const move = () => {
            if (!preview) return;
            const p = snap();
            preview.position.set(p.x, p.y);
        };
        const finish = (value) => {
            canvas.stage.off("pointermove", move);
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", key, true);
            try {
                preview?.destroy?.();
            } catch {
                /* ignore */
            }
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) finish(null);
            else finish(snap());
        };
        const key = (event) => {
            if (event.key === "Escape") finish(null);
        };
        canvas.stage.on("pointermove", move);
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", key, true);
    });
}

/** GM: the Thrall effect ended, so the thrall is gone */
export async function onThrallEffectDeleted(item) {
    const tokenUuid = item?.flags?.[MOD]?.thrallEffect?.tokenUuid;
    if (!tokenUuid || !isActiveGM()) return;
    const token = fromUuidSync(tokenUuid);
    if (token && token.parent?.tokens?.has?.(token.id)) {
        await token.delete({ [MOD]: { expired: true } }).catch((err) => log("Could not remove the thrall:", err?.message));
    }
}

/** Caster's client, from the chat hook */
export async function onCreateMine(message) {
    if (!isSpellCastMessage(message)) return;
    await onThrallCast(message);
}

/* -------------------------------------------- */
/*  Thralls (Create Thrall and friends)         */
/* -------------------------------------------- */

export const Q_THRALL = `${MOD}.thrall`;
const MONSTER_CORE = "Compendium.pf2e.pathfinder-monster-core.Actor";

/**
 * Token art by Grim Fascination. Appearance only: the bestiary creature's art is borrowed
 * (from an art module when one is installed), otherwise a system icon is used.
 */
const THRALL_ART = {
    bone: { actors: [`${MONSTER_CORE}.trchDxbDR2TiPMxT`], icon: "systems/pf2e/icons/ancestries/skeleton.webp" },
    flesh: { actors: [`${MONSTER_CORE}.Xo4IGzw28hivgMmM`, `${MONSTER_CORE}.aWiTcxAySoYjUP6T`], icon: "systems/pf2e/icons/spells/shadow-zombie.webp" },
    blood: { actors: [`${MONSTER_CORE}.dFzTXkrpoOOdbzuW`], icon: "systems/pf2e/icons/spells/vampiric-exsanguination.webp" },
    spirit: { actors: [`${MONSTER_CORE}.N98ug9jQHqeFoK1N`], icon: "systems/pf2e/icons/spells/ghostly-shift.webp" },
    none: { actors: [`${MONSTER_CORE}.trchDxbDR2TiPMxT`, `${MONSTER_CORE}.Xo4IGzw28hivgMmM`], icon: "systems/pf2e/icons/spells/create-undead.webp" },
};

/** Spells that make thralls of their own kind */
const THRALL_VARIANTS = {
    "create-thrall": { createThrall: true, count: 2 },
    "bloody-tendrils": { name: "Bloody Tendril", count: 3, perRanks: { from: 3, every: 3 }, size: "med", speed: 0, reach: 10, immunePhysical: true, art: "blood" },
    "skeletal-lancers": { name: "Skeletal Lancer", count: 5, speed: 30, reach: 10, damageType: "piercing", art: "bone" },
    "recurring-nightmare": { name: "Nightmare", count: 1, fly: 60, damageType: "void", allowOccupied: true, art: "spirit" },
    "conglomerate-of-limbs": { name: "Conglomerate of Limbs", count: 1, size: "huge", hp: 40, hpPerRank: { from: 4, each: 10 }, speed: 25, reach: 10, art: "flesh" },
    "perfected-thrall": { name: "Perfected Thrall", count: 1, hp: 200, speed: 40 },
    "living-graveyard": { name: "Living Graveyard", count: 1, size: "grg", hp: 400, speed: 60, reach: 15, damageType: "bludgeoning", art: "bone" },
};

export function slugOf(item) {
    return item?.slug ?? item?.system?.slug ?? String(item?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** How a spell makes thralls: count, whether it's "up to", and the spell's own tweaks. Null if it makes none */
export function thrallSpec(spell) {
    if (!spell) return null;
    const traits = spell.system?.traits?.value ?? [];
    if (!traits.includes("thrall")) return null;
    const slug = slugOf(spell);
    const range = Number(String(spell.system?.range?.value ?? "").match(/(\d+)\s*f/)?.[1] ?? 30);
    const variant = THRALL_VARIANTS[slug];
    const rank = spell.rank ?? spell.system?.level?.value ?? 1;
    if (variant) {
        let count = variant.count;
        if (variant.perRanks && rank > variant.perRanks.from) count += Math.floor((rank - variant.perRanks.from) / variant.perRanks.every);
        let hp = variant.hp ?? null;
        if (hp && variant.hpPerRank && rank > variant.hpPerRank.from) hp += (rank - variant.hpPerRank.from) * variant.hpPerRank.each;
        return { ...variant, slug, range, count, hp, upTo: !variant.createThrall && count > 1 };
    }
    // "You create up to 3 thralls in range", "You create a thrall within range"
    const text = stripTags(introOf(rawDescription(spell)));
    const m = text.match(/\bYou create (up to )?(\d+|an?|one|two|three|four|five|six) (?:(Small|Medium) )?thralls?\b[^.]*?\b(?:with)?in range/i);
    if (!m) return null;
    const count = Number(m[2]) || NUMBER_WORDS[m[2].toLowerCase()] || 1;
    const size = m[3] ? { small: "sm", medium: "med" }[m[3].toLowerCase()] : null;
    return { slug, range, count, upTo: !!m[1] && count > 1, size };
}

/** The caster's Grim Fascination: "bone", "flesh", "blood", "spirit"… or "none" */
export function grimFascinationOf(actor) {
    const feats = actor?.itemTypes?.feat ?? actor?.items?.filter?.((i) => i.type === "feat") ?? [];
    const own = feats.find((i) => (i.system?.traits?.otherTags ?? []).includes("necromancer-grim-fascination"));
    if (own) return slugOf(own);
    // The Grim Fascination feature remembers the choice as a UUID
    for (const item of feats) {
        const uuid = item.flags?.pf2e?.rulesSelections?.grimFascination;
        if (typeof uuid !== "string") continue;
        const id = uuid.split(".").pop();
        const known = { gyN8OZZ3txxIAKLf: "blood", "4Y2Bt7bvuOeptAqS": "bone", nJLKij2UY2nxVmb9: "flesh", qle7hjEReQK0nByC: "spirit" }[id];
        if (known) return known;
        const doc = fromUuidSync?.(uuid);
        if (doc?.name) return slugOf(doc);
    }
    return "none";
}

function isDefaultArt(path) {
    return !path || /default-icons|mystery-man|icons\/svg\//.test(path);
}

const thrallArtCache = new Map();

/** Art for a compendium actor: an art module's mapping first, then the actor's own picture */
async function compendiumActorArt(uuid) {
    if (thrallArtCache.has(uuid)) return thrallArtCache.get(uuid);
    let art = null;
    const core = game.compendiumArt?.get?.(uuid);
    if (core) {
        const token = typeof core.token === "string" ? core.token : (core.token?.texture?.src ?? core.token?.img);
        art = { img: core.actor ?? token, token: token ?? core.actor, scale: core.token?.texture?.scaleX ?? core.token?.scale };
    }
    if (!art) {
        const mapped = game.pf2e?.system?.moduleArt?.map?.get?.(uuid);
        if (mapped) art = { img: mapped.img, token: mapped.prototypeToken?.texture?.src ?? mapped.img, scale: mapped.prototypeToken?.texture?.scaleX };
    }
    if (!art) {
        try {
            const doc = await fromUuid(uuid);
            const token = doc?.prototypeToken?.texture?.src;
            if (doc && (!isDefaultArt(doc.img) || !isDefaultArt(token))) {
                art = { img: isDefaultArt(doc.img) ? token : doc.img, token: isDefaultArt(token) ? doc.img : token };
            }
        } catch {
            /* the compendium may be missing */
        }
    }
    if (art && isDefaultArt(art.img) && isDefaultArt(art.token)) art = null;
    thrallArtCache.set(uuid, art);
    return art;
}

/** Thrall art for a fascination (or a spell's own look) */
export async function thrallArt(key) {
    const entry = THRALL_ART[key] ?? THRALL_ART.none;
    for (const uuid of entry.actors) {
        const art = await compendiumActorArt(uuid);
        if (art) return { img: art.img || art.token, token: art.token || art.img, scale: art.scale ?? null };
    }
    return { img: entry.icon, token: entry.icon, scale: null };
}

/** Thrall Strike damage dice: 1d6, +1d6 at 5th level and every 4 levels after */
function thrallDice(level) {
    return 1 + Math.max(0, Math.floor((Number(level ?? 1) - 1) / 4));
}

export function spellAttackOf(spell, actor) {
    const entry = spell?.spellcasting;
    const mod = entry?.statistic?.check?.mod ?? entry?.statistic?.mod ?? entry?.attack?.totalModifier;
    if (Number.isFinite(mod)) return mod;
    const dc = entry?.statistic?.dc?.value ?? actor?.system?.attributes?.classOrSpellDC?.value;
    return Number.isFinite(dc) ? dc - 10 : 0;
}

/** The thrall's stat block, built from the trait's rules */
function thrallActorSource({ name, level, attack, size, speed, fly, reach, damageType, fascination, immunePhysical, art, casterName, spellName, holiness = null, extraSpeed = null, damageBonus = 0, hp = null }) {
    const dice = thrallDice(level);
    const versatile = [];
    if (!damageType) versatile.push("versatile-p", "versatile-s");
    if (!damageType && fascination === "spirit") versatile.push("versatile-spirit", "versatile-void");
    const traits = ["unarmed", ...versatile];
    if (reach) traits.push(`reach-${reach}`);
    // The Hallowed Dead / The Unholy Dead: the trait, and 1 spirit damage (2 at 10th level)
    if (holiness) traits.push(holiness);
    const otherSpeeds = [];
    if (fly) otherSpeeds.push({ type: "fly", value: fly });
    // Mobile Thralls: a climb, swim or (8th level) fly Speed equal to its land Speed
    if (extraSpeed && speed > 0 && !otherSpeeds.some((o) => o.type === extraSpeed)) otherSpeeds.push({ type: extraSpeed, value: speed });
    const damageRolls = { thrallstrike: { damage: damageBonus ? `${dice}d6+${damageBonus}` : `${dice}d6`, damageType: damageType ?? "bludgeoning" } };
    if (holiness) damageRolls.thrallholy = { damage: String(level >= 10 ? 2 : 1), damageType: "spirit" };
    const immunities = ["bleed", "death-effects", "disease", "mental", "poison"];
    if (immunePhysical) immunities.push("physical");
    const notes = t("Thrall.Notes", { caster: esc(casterName), spell: esc(spellName) });
    return {
        name,
        type: "npc",
        img: art.img,
        system: {
            abilities: { str: { mod: 0 }, dex: { mod: 0 }, con: { mod: 0 }, int: { mod: -5 }, wis: { mod: 0 }, cha: { mod: -5 } },
            attributes: {
                ac: { value: 10, details: t("Thrall.AutoHit") },
                allSaves: { value: t("Thrall.AutoFail") },
                hp: { value: hp ?? 1, max: hp ?? 1, temp: 0, details: "" },
                immunities: immunities.map((type) => ({ type, exceptions: [] })),
                speed: { value: speed, otherSpeeds, details: "" },
            },
            initiative: { statistic: "perception" },
            perception: { mod: 0, details: "", senses: [] },
            saves: { fortitude: { value: 0, saveDetail: "" }, reflex: { value: 0, saveDetail: "" }, will: { value: 0, saveDetail: "" } },
            details: { level: { value: -1 }, publicNotes: notes, privateNotes: "", blurb: "", languages: { value: [], details: "" } },
            traits: { rarity: "common", size: { value: size }, value: ["mindless", "undead", ...(holiness ? [holiness] : [])] },
        },
        prototypeToken: {
            name,
            texture: { src: art.token, ...(art.scale ? { scaleX: art.scale, scaleY: art.scale } : {}) },
            actorLink: false,
        },
        items: [
            {
                type: "melee",
                name: t("Thrall.Strike"),
                img: "systems/pf2e/icons/default-icons/melee.svg",
                system: {
                    bonus: { value: attack },
                    damageRolls,
                    attackEffects: { value: [] },
                    traits: { value: traits, rarity: "common" },
                    description: { value: `<p>${t("Thrall.StrikeText")}</p>` },
                    range: null,
                    rules: [],
                },
            },
            {
                type: "action",
                name: t("Thrall.TraitName"),
                img: "systems/pf2e/icons/actions/Passive.webp",
                system: {
                    actionType: { value: "passive" },
                    actions: { value: null },
                    category: "defensive",
                    traits: { value: ["thrall"] },
                    description: { value: `<p>${t("Thrall.TraitText")}</p>` },
                    rules: [
                        // Its own checks fail…
                        ...["saving-throw", "skill-check", "perception-check"].map((selector) => ({
                            key: "AdjustDegreeOfSuccess",
                            selector,
                            adjustment: { all: "to-failure" },
                        })),
                        // …and every check against it succeeds
                        {
                            key: "AdjustDegreeOfSuccess",
                            selector: "check",
                            affects: "origin",
                            adjustment: { failure: "to-success", "critical-failure": "to-success" },
                        },
                    ],
                },
            },
        ],
        flags: { [MOD]: { thrall: true } },
    };
}

/** Caster's client: how many, what size, and Command or not */
async function askThrallOptions(spell, spec, caster) {
    const puppeteer = spec.createThrall && (caster?.itemTypes?.feat ?? []).some((i) => slugOf(i) === "puppeteer");
    const sizePick = !spec.size;
    const rows = [];
    if (spec.createThrall) {
        rows.push(`<label><input type="radio" name="mode" value="two" checked> ${t("Thrall.Two")}</label>`);
        rows.push(`<label><input type="radio" name="mode" value="command"> ${t("Thrall.OneCommand")}</label>`);
        if (puppeteer) rows.push(`<label><input type="checkbox" name="extra"> ${t("Thrall.Proliferation")}</label>`);
    } else if (spec.upTo) {
        rows.push(`<label>${t("Thrall.HowMany")} <input type="number" name="count" min="1" max="${spec.count}" value="${spec.count}" step="1"></label>`);
    }
    if (sizePick) {
        rows.push(`<label>${t("Thrall.Size")} <select name="size">
            <option value="med" selected>${esc(game.i18n.localize(CONFIG.PF2E?.actorSizes?.med ?? "Medium"))}</option>
            <option value="sm">${esc(game.i18n.localize(CONFIG.PF2E?.actorSizes?.sm ?? "Small"))}</option>
        </select></label>`);
    }
    const mobile = mobileChoices(caster, spec);
    if (mobile.length) {
        const last = caster?.getFlag?.(MOD, "mobileThralls");
        rows.push(`<label>${t("Thrall.Mobile")} <select name="extraSpeed">${mobile
            .map((m) => `<option value="${m}" ${m === last ? "selected" : ""}>${esc(t(`Thrall.Speed.${m}`))}</option>`)
            .join("")}</select></label>`);
    }
    if (!rows.length) return { count: spec.count, size: spec.size ?? "med", command: false, extraSpeed: null };
    const content = `<div class="pnca-thrall"><p>${t("Thrall.Intro", { spell: esc(spell.name), range: spec.range })}</p>${rows.join("")}</div>`;
    const result = await foundry.applications.api.DialogV2.wait({
        window: { title: t("Thrall.Title", { spell: spell.name }), icon: "fa-solid fa-skull" },
        classes: ["pnca-thrall-dialog"],
        content,
        buttons: [
            {
                action: "create",
                label: t("Thrall.Create"),
                icon: "fa-solid fa-skull",
                default: true,
                callback: (_event, button) => {
                    const f = button.form?.elements ?? {};
                    const mode = f.mode?.value ?? "two";
                    let count = spec.createThrall ? (mode === "command" ? 1 : 2) : Number(f.count?.value ?? spec.count);
                    if (f.extra?.checked) count += 1;
                    count = Math.max(1, Math.min(Number.isFinite(count) ? count : spec.count, spec.count + (f.extra?.checked ? 1 : 0)));
                    return { count, size: f.size?.value ?? spec.size ?? "med", command: spec.createThrall && mode === "command", extraSpeed: f.extraSpeed?.value || null };
                },
            },
            { action: "cancel", label: t("Thrall.Cancel"), icon: "fa-solid fa-xmark", callback: () => null },
        ],
        rejectClose: false,
    });
    return result && typeof result === "object" ? result : null;
}

export function squareRect(point, squares = 1) {
    const size = canvas.grid.size * squares;
    return { x: point.x, y: point.y, w: size, h: size };
}

export function rectsOverlap(a, b) {
    return a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
}

/** Why a square can't take a thrall: out of range or occupied (null if it's fine) */
export function thrallSpotProblem(point, { casterToken, range, taken, allowOccupied, squares = 1 }) {
    const rect = squareRect(point, squares);
    const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    const origin = casterToken?.object?.center ?? casterToken?.center;
    if (origin && range) {
        let distance = null;
        try {
            distance = canvas.grid.measurePath([origin, center]).distance;
        } catch {
            const px = Math.hypot(center.x - origin.x, center.y - origin.y);
            distance = (px / canvas.grid.size) * (canvas.grid.distance ?? 5);
        }
        // Measured to the edge of the caster's space
        const reachOut = Math.max(0, ((casterToken?.width ?? 1) - 1) / 2) * (canvas.grid.distance ?? 5);
        if (distance > range + reachOut + 0.01) return t("Thrall.OutOfRange", { range });
    }
    if (taken.some((r) => rectsOverlap(r, rect))) return t("Thrall.Occupied");
    if (!allowOccupied) {
        for (const token of canvas.tokens?.placeables ?? []) {
            const d = token.document ?? token;
            const other = { x: d.x, y: d.y, w: (d.width ?? 1) * canvas.grid.size, h: (d.height ?? 1) * canvas.grid.size };
            if (rectsOverlap(other, rect)) return t("Thrall.Occupied");
        }
    }
    return null;
}

/** Caster's client: after casting Create Thrall (or another thrall spell), choose, place, ask the GM to create them */
export async function onThrallCast(message) {
    if (!setting("necThralls")) return;
    const spell = spellOf(message);
    const spec = thrallSpec(spell);
    if (!spec) return;
    const caster = message.actor ?? spell.actor;
    if (!caster) return;
    const casterToken = message.token ?? caster.getActiveTokens?.(false, true)?.[0] ?? null;

    const options = await askThrallOptions(spell, spec, caster);
    if (!options) return;
    if (options.extraSpeed) caster.setFlag?.(MOD, "mobileThralls", options.extraSpeed)?.catch?.(() => {});
    const fascination = grimFascinationOf(caster);
    const art = await thrallArt(spec.art ?? fascination);
    const size = spec.size ?? options.size ?? "med";
    const points = await placeThralls({ count: options.count, img: art.token, casterToken, range: spec.range, allowOccupied: spec.allowOccupied, squares: SIZE_SQUARES[size] ?? 1 });
    if (!points.length) return;
    const data = await thrallData(caster, { spell, spec, points, size, casterToken, extraSpeed: options.extraSpeed, art });
    if (!(await sendThralls(data))) return;
    for (const fn of createdHandlers) await Promise.resolve(fn({ caster, spell, spec, points, size })).catch((err) => warn("Thralls created", err));
    if (options.command) await postCommandAThrall(caster).catch((err) => warn("Command a Thrall", err));
}

/** Does the actor have this feat (or class feature)? */
export function hasFeat(actor, slug) {
    return (actor?.itemTypes?.feat ?? []).some((i) => slugOf(i) === slug);
}

/** The Hallowed Dead / The Unholy Dead */
export function holinessOf(actor) {
    if (hasFeat(actor, "the-hallowed-dead")) return "holy";
    if (hasFeat(actor, "the-unholy-dead")) return "unholy";
    return null;
}

/** Mobile Thralls: climb or swim, and fly from 8th level (not for thralls that can't move) */
function mobileChoices(actor, spec = {}) {
    if (!hasFeat(actor, "mobile-thralls") || spec.speed === 0) return [];
    const level = Number(actor?.level ?? actor?.system?.details?.level?.value ?? 1);
    return level >= 8 ? ["climb", "swim", "fly"] : ["climb", "swim"];
}

/** The caster's best spell attack modifier and spell DC (for thralls made without a spell) */
export function casterSpellStats(actor, spell = null) {
    if (spell?.spellcasting) {
        const attack = spellAttackOf(spell, actor);
        const dc = spell.spellcasting?.statistic?.dc?.value ?? attack + 10;
        return { attack, dc };
    }
    let attack = null, dc = null;
    for (const entry of actor?.spellcasting?.contents ?? actor?.spellcasting ?? []) {
        const mod = entry?.statistic?.check?.mod;
        if (Number.isFinite(mod) && (attack === null || mod > attack)) {
            attack = mod;
            dc = entry.statistic?.dc?.value ?? mod + 10;
        }
    }
    if (attack === null) {
        const classDC = actor?.system?.attributes?.classOrSpellDC?.value;
        attack = Number.isFinite(classDC) ? classDC - 10 : 0;
        dc = Number.isFinite(classDC) ? classDC : 10;
    }
    return { attack, dc };
}

/** Click squares for thralls, one at a time (refusing bad squares); resolves to the points chosen */
export const SIZE_SQUARES = { tiny: 1, sm: 1, med: 1, lg: 2, huge: 3, grg: 4 };

export async function placeThralls({ count, img, casterToken, range, allowOccupied = false, origin = null, squares = 1 }) {
    const points = [];
    const taken = [];
    while (points.length < count) {
        ui.notifications.info(t("Thrall.PlaceN", { n: points.length + 1, count }));
        const point = await pickLocation({ img, squares });
        if (!point) break;
        const problem = thrallSpotProblem(point, { casterToken: origin ?? casterToken, range, taken, allowOccupied, squares });
        if (problem) {
            ui.notifications.warn(problem);
            continue;
        }
        points.push(point);
        taken.push(squareRect(point, squares));
    }
    return points;
}

/** Everything the GM needs to create thralls for a caster (from a spell, or from a feat or reaction) */
export async function thrallData(caster, { spell = null, spec = {}, points, size = "med", casterToken = null, extraSpeed = undefined, art = null, name = null, variant = null, sourceName = null, damageBonus = 0, duration = null } = {}) {
    const fascination = grimFascinationOf(caster);
    art ??= await thrallArt(spec.art ?? fascination);
    casterToken ??= caster.getActiveTokens?.(false, true)?.[0] ?? null;
    if (extraSpeed === undefined) {
        const choices = mobileChoices(caster, spec);
        const last = caster.getFlag?.(MOD, "mobileThralls");
        extraSpeed = choices.includes(last) ? last : (choices[0] ?? null);
    }
    const stats = casterSpellStats(caster, spell);
    const baseSpeed = spec.speed ?? 15;
    return {
        sceneId: canvas.scene?.id,
        points,
        casterUuid: caster.uuid,
        casterTokenUuid: casterToken?.uuid ?? null,
        userId: game.user.id,
        spellUuid: spell?.uuid ?? null,
        spellName: spell?.name ?? sourceName ?? t("Thrall.Name"),
        spellImg: spell?.img ?? "icons/svg/skull.svg",
        duration: duration ?? (spell ? spellDurationOf(spell) : null) ?? { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
        name: name ?? spec.name ?? t("Thrall.Name"),
        variant: variant ?? spec.slug ?? "thrall",
        size,
        speed: baseSpeed + (fascination === "bone" && baseSpeed !== 0 ? 5 : 0),
        fly: spec.fly ?? null,
        reach: spec.reach ?? null,
        damageType: spec.damageType ?? null,
        immunePhysical: !!spec.immunePhysical,
        attack: stats.attack,
        dc: stats.dc,
        rank: spell?.rank ?? null,
        level: caster.level ?? caster.system?.details?.level?.value ?? 1,
        fascination,
        holiness: holinessOf(caster),
        extraSpeed: extraSpeed ?? null,
        damageBonus,
        hp: spec.hp ?? null,
        art,
    };
}

/** Ask the GM's client to create the thralls; resolves to true when it did */
export async function sendThralls(data) {
    const gm = game.users.activeGM;
    if (!gm) {
        ui.notifications.warn(t("Thrall.NeedGM"));
        return false;
    }
    try {
        if (gm.isSelf) return !!(await handleThrallQuery(data));
        return !!(await gm.query(Q_THRALL, data, { timeout: 30_000 }));
    } catch (err) {
        warn("Creating thralls failed", err);
        ui.notifications.error(t("Thrall.Failed"));
        return false;
    }
}

/** Create thralls at these points (top-left corners) for a caster */
export async function createThrallsAt(caster, points, options = {}) {
    if (!points?.length) return false;
    const data = await thrallData(caster, { ...options, points });
    return sendThralls(data);
}

/** Show the caster's Command a Thrall action, ready to use */
async function postCommandAThrall(caster) {
    let action = (caster.itemTypes?.action ?? []).find((i) => slugOf(i) === "command-a-thrall");
    if (!action) {
        const source = await fromUuid("Compendium.pf2e.actionspf2e.Item.Gja1hFvwLUVkcQC9");
        if (source) action = new Item.implementation(source.toObject(), { parent: caster });
    }
    await action?.toMessage?.();
}

/** GM's client: one world actor per caster and kind of thrall, refreshed each cast, then the tokens */
export async function handleThrallQuery(data) {
    if (!game.user.isGM) return false;
    const caster = data.casterUuid ? await fromUuid(data.casterUuid) : null;
    const user = game.users.get(data.userId);
    if (!caster || !user || !caster.testUserPermission(user, "OWNER")) return false;
    const scene = game.scenes.get(data.sceneId);
    if (!scene || !Array.isArray(data.points) || !data.points.length) return false;

    const folder = await summonFolder();
    const key = `${caster.id}-${data.variant ?? "thrall"}`;
    const name = `${data.name} (${caster.name})`;
    const source = thrallActorSource({ ...data, name, casterName: caster.name, spellName: data.spellName });
    source.folder = folder?.id ?? null;
    source.flags[MOD].thrall = { key, caster: caster.uuid, variant: data.variant ?? "thrall", rank: data.rank ?? null, dc: data.dc ?? null };

    const owners = game.users.filter((u) => !u.isGM && caster.testUserPermission(u, "OWNER")).map((u) => u.id);
    const ownership = { default: 0 };
    for (const id of owners) ownership[id] = 3;
    source.ownership = ownership;

    let actor = game.actors.find((a) => a.flags?.[MOD]?.thrall?.key === key);
    if (actor) {
        // Same caster, same kind: refresh the stats (level, spell attack, size, art)
        const { items, type: _type, ...rest } = source;
        await actor.update(rest, { diff: false, recursive: true });
        const old = actor.items.map((i) => i.id);
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old);
        await actor.createEmbeddedDocuments("Item", items);
    } else {
        actor = await Actor.implementation.create(source);
    }
    if (!actor) return false;

    const casterToken = data.casterTokenUuid ? await fromUuid(data.casterTokenUuid) : null;
    const disposition = casterToken?.disposition ?? CONST.TOKEN_DISPOSITIONS?.FRIENDLY ?? 1;
    const tokens = [];
    for (const point of data.points) {
        const doc = await actor.getTokenDocument({ x: point.x, y: point.y, actorLink: false, disposition });
        tokens.push(doc.toObject());
    }
    const created = await scene.createEmbeddedDocuments("Token", tokens);
    await createThrallSpaces(scene, created ?? []).catch((err) => log("Thrall spaces:", err?.message));
    for (const token of created ?? []) {
        const thrall = token.actor;
        if (!thrall) continue;
        await thrall.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Thrall.EffectName", { spell: data.spellName }),
                img: data.spellImg || "icons/svg/skull.svg",
                system: {
                    slug: `${MOD}-thrall`,
                    description: { value: `<p>${esc(t("Thrall.EffectText", { spell: data.spellName, caster: caster.name }))}</p>` },
                    duration: data.duration,
                    tokenIcon: { show: true },
                    rules: [],
                    context: {
                        origin: { actor: caster.uuid, token: casterToken?.uuid ?? null, item: data.spellUuid ?? null, spellcasting: null, rollOptions: [] },
                        target: { actor: thrall.uuid, token: token.uuid },
                        roll: null,
                    },
                },
                // Ending the effect removes the token (the thrall is destroyed)
                flags: { [MOD]: { thrallEffect: { tokenUuid: token.uuid } } },
            },
        ]);
    }
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor: caster, token: casterToken }),
            content: `<div class="pnca-note"><p>${t("Thrall.Chat", { caster: esc(caster.name), count: created?.length ?? 0, creature: esc(data.name), spell: esc(data.spellName) })}</p></div>`,
        });
    } catch {
        /* ignore */
    }
    return true;
}

/* -------------------------------------------- */
/*  Destroyed thralls: Blood and Flesh          */
/* -------------------------------------------- */

export const Q_FLESH = `${MOD}.fleshTerrain`;
const destroyedThralls = new Set();

/** The world thrall actor behind a token (its flags say whose thrall it is) */
export function thrallInfoOf(tokenDoc) {
    const base = tokenDoc?.actorId ? game.actors?.get?.(tokenDoc.actorId) : null;
    const flagsOf = (doc) => doc?.flags?.[MOD]?.thrall ?? doc?.flags?.[LEGACY]?.thrall;
    const info = flagsOf(base) ?? flagsOf(tokenDoc?.actor);
    return info && typeof info === "object" ? info : null;
}

/** A caster's thrall tokens on a scene */
export function thrallsOf(caster, scene = canvas?.scene) {
    if (!caster || !scene) return [];
    return [...(scene.tokens ?? [])].filter((tok) => thrallInfoOf(tok)?.caster === caster.uuid);
}

/**
 * What the caster's thrall abilities can use: their thralls, plus summoned undead with Conjurer of Corpses and an
 * undead familiar with Undead Familiar ("as if they were thralls")
 */
export function thrallCandidates(caster, scene = canvas?.scene) {
    const list = thrallsOf(caster, scene);
    const conjurer = hasFeat(caster, "conjurer-of-corpses");
    const familiar = hasFeat(caster, "undead-familiar");
    if (!conjurer && !familiar) return list;
    for (const tok of scene?.tokens ?? []) {
        const actor = tok.actor;
        if (!actor || list.includes(tok)) continue;
        const traits = actor.system?.traits?.value ?? [];
        if (conjurer && traits.includes("undead") && traits.includes("summoned")) {
            const mine = (actor.itemTypes?.effect ?? []).some((e) => e.flags?.["pf2e-spell-auto-apply"]?.summon && e.system?.context?.origin?.actor === caster.uuid);
            if (mine) list.push(tok);
        } else if (familiar && actor.type === "familiar" && (actor.system?.master?.id === caster.id || actor.master === caster)) {
            list.push(tok);
        }
    }
    return list;
}

/** Destroy a thrall (the GM's client removes the token); reason "caster" means the caster destroyed it */
export async function destroyThrall(tokenDoc, reason = "caster") {
    if (!tokenDoc) return false;
    return !!(await asGM({ action: "destroyThrall", token: tokenDoc.uuid, reason }));
}
onGM("destroyThrall", async ({ token, reason }) => {
    const doc = await fromUuid(token);
    if (!doc || !doc.parent?.tokens?.has?.(doc.id)) return false;
    // Perfected Thrall: an ability that would destroy it takes 20 Hit Points instead
    if (thrallInfoOf(doc)?.variant === "perfected-thrall" && reason === "caster") {
        const hp = doc.actor?.system?.attributes?.hp?.value ?? 0;
        if (hp > 20) {
            await doc.actor.update({ "system.attributes.hp.value": hp - 20 });
            return true;
        }
    }
    if (!thrallInfoOf(doc)) {
        // A summoned undead or an undead familiar used as a thrall
        const owner = doc.actor?.type === "familiar" ? doc.actor.system?.master?.id : null;
        const caster = owner ? game.actors.get(owner) : findSummoner(doc);
        if (doc.actor?.type === "familiar") await doc.actor.update({ "system.attributes.hp.value": 0 });
        else await doc.delete({ [MOD]: { byCaster: reason === "caster" } });
        if (caster) await thrallDestroyed(caster, doc, reason === "caster", {});
        return true;
    }
    await doc.delete({ [MOD]: { byCaster: reason === "caster" } });
    return true;
});

function findSummoner(doc) {
    const effect = (doc.actor?.itemTypes?.effect ?? []).find((e) => e.flags?.["pf2e-spell-auto-apply"]?.summon);
    const uuid = effect?.system?.context?.origin?.actor;
    return uuid ? fromUuidSync(uuid) : null;
}

/** Other modules' reactions to a destroyed thrall: fn({ caster, tokenDoc, byCaster }) */
export const destroyHandlers = [];

/** After a thrall spell's thralls are created: fn({ caster, spell, spec, points, size }) */
export const createdHandlers = [];

/** Reactions to a creature (not a thrall) dropping to 0 HP: fn({ actor, token }) */
export const deathHandlers = [];
/** Other modules (the Reaction Prompter) hook in here: a token moved (GM), a message was created (its author / GM), a feat or action's card was posted */
export const moveHandlers = [];
export const mineMessageHandlers = [];
export const gmMessageHandlers = [];
export const featUseHandlers = {};

/** GM: a thrall at 0 HP is destroyed, so its token goes */
export async function onThrallHp(actor, changes) {
    if (!setting("necThralls") || !isActiveGM()) return;
    const hp = changes?.system?.attributes?.hp?.value;
    if (hp === undefined || hp > 0) return;
    const token = actor?.token ?? actor?.parent ?? actor?.getActiveTokens?.(false, true)?.[0] ?? null;
    if (!token) return;
    if (!thrallInfoOf(token)) {
        // Some other creature died (Inevitable Return and friends)
        for (const fn of deathHandlers) await Promise.resolve(fn({ actor, token })).catch((err) => warn("Creature died", err));
        return;
    }
    if (destroyedThralls.has(token.uuid)) return;
    destroyedThralls.add(token.uuid);
    // Let the damage card finish first
    setTimeout(() => {
        if (token.parent?.tokens?.has?.(token.id)) token.delete({ [MOD]: { destroyed: true } }).catch((err) => log("Removing a destroyed thrall:", err?.message));
    }, 750);
}

/** GM: a thrall token removed for any reason was destroyed (that includes its duration running out) */
export async function onThrallTokenDeleted(tokenDoc, options, userId = null) {
    if (!setting("necThralls") || !isActiveGM()) return;
    const info = thrallInfoOf(tokenDoc);
    if (!info?.caster) return;
    await removeThrallSpaces(tokenDoc).catch(() => {});
    const caster = await fromUuid(info.caster);
    if (!caster) return;
    // "You destroy a thrall": the caster's own doing, not damage or the duration running out
    const opts = options?.[MOD] ?? {};
    const user = userId ? game.users.get(userId) : null;
    const byCaster = !!opts.byCaster || (!opts.destroyed && !opts.expired && opts.byCaster !== false && !!user && (user.isGM || !!caster.testUserPermission?.(user, "OWNER")));
    await thrallDestroyed(caster, tokenDoc, byCaster, info);
}

/** Everything that happens when a thrall is destroyed */
async function thrallDestroyed(caster, tokenDoc, byCaster, info) {
    const fascination = grimFascinationOf(caster);
    if (fascination === "blood") await bloodThrallHeal(caster, tokenDoc);
    else if (fascination === "flesh") await fleshThrallTerrain(caster, tokenDoc);
    for (const fn of destroyHandlers) {
        try {
            await fn({ caster, tokenDoc, byCaster, info });
        } catch (err) {
            warn("Destroyed thrall", err);
        }
    }
}

/** Blood: regain 1 HP, +1 at 5th level and every 4 levels after */
async function bloodThrallHeal(caster, tokenDoc) {
    const level = Number(caster.level ?? caster.system?.details?.level?.value ?? 1);
    const amount = Math.max(1, Math.ceil(level / 4));
    const hp = caster.system?.attributes?.hp;
    if (!hp) return;
    const gained = Math.max(0, Math.min(amount, (hp.max ?? 0) - (hp.value ?? 0)));
    if (gained > 0) await caster.update({ "system.attributes.hp.value": hp.value + gained });
    const key = gained > 0 ? "Thrall.BloodHeal" : "Thrall.BloodFull";
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: caster }),
        content: `<div class="pnca-note"><p>${t(key, { caster: esc(caster.name), thrall: esc(tokenDoc.name), amount: gained || amount })}</p></div>`,
        flags: { [MOD]: { thrallDestroyed: { kind: "blood", amount: gained } } },
    }).catch(() => {});
}

/** Who answers the Flesh question: the caster's player if they're on, otherwise the GM */
function fleshAsker(caster) {
    const player = game.users.find((u) => u.active && !u.isGM && caster.testUserPermission?.(u, "OWNER"));
    return player ?? game.user;
}

/** Flesh: the caster may leave difficult terrain in the thrall's space for 10 minutes */
async function fleshThrallTerrain(caster, tokenDoc) {
    const scene = tokenDoc.parent;
    if (!scene) return;
    const asker = fleshAsker(caster);
    const data = { caster: caster.name, thrall: tokenDoc.name };
    let yes = false;
    try {
        yes = asker.isSelf ? await askFleshTerrain(data) : await asker.query(Q_FLESH, data, { timeout: 60_000 });
    } catch {
        yes = false;
    }
    if (!yes) return;
    const grid = scene.grid?.size ?? canvas.grid?.size ?? 100;
    const shape = {
        type: "rectangle",
        x: tokenDoc.x,
        y: tokenDoc.y,
        width: (tokenDoc.width ?? 1) * grid,
        height: (tokenDoc.height ?? 1) * grid,
        rotation: 0,
    };
    const ground = Object.keys(CONFIG.Token?.movement?.actions ?? { walk: 1, crawl: 1, climb: 1, swim: 1, burrow: 1 }).filter((a) => !["fly", "blink", "displace"].includes(a));
    const difficulties = Object.fromEntries(ground.map((a) => [a, 2]));
    const seconds = 600;
    const [region] = await scene.createEmbeddedDocuments("Region", [
        {
            name: t("Thrall.FleshName", { caster: caster.name }),
            shapes: [shape],
            color: "#7a2e2e",
            highlightMode: "coverage",
            visibility: CONST.REGION_VISIBILITY?.ALWAYS ?? 2,
            behaviors: [{ type: "modifyMovementCost", name: t("Thrall.FleshName", { caster: caster.name }), system: { difficulties } }],
            flags: { [TOOLBELT]: { targetHelper: { skip: true } }, [MOD]: { fleshTerrain: { caster: caster.uuid, expires: (game.time?.worldTime ?? 0) + seconds } } },
        },
    ]);
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: caster }),
        content: `<div class="pnca-note"><p>${t("Thrall.FleshPosted", { caster: esc(caster.name), thrall: esc(tokenDoc.name) })}</p></div>`,
        flags: { [MOD]: { thrallDestroyed: { kind: "flesh", region: region?.id ?? null } } },
    }).catch(() => {});
    return region;
}

/** The caster's client: leave difficult terrain or not */
export async function askFleshTerrain(data) {
    try {
        return !!(await foundry.applications.api.DialogV2.confirm({
            window: { title: t("Thrall.FleshTitle"), icon: "fa-solid fa-skull" },
            content: `<p>${t("Thrall.FleshAsk", { thrall: esc(data.thrall ?? ""), caster: esc(data.caster ?? "") })}</p>`,
            rejectClose: false,
        }));
    } catch {
        return false;
    }
}

/** GM: Flesh's difficult terrain lasts 10 minutes of game time (a round is 6 seconds) */
export async function expireFleshTerrain() {
    if (!isActiveGM()) return;
    const now = game.time?.worldTime ?? 0;
    for (const scene of game.scenes ?? []) {
        const old = (scene.regions ?? []).filter((r) => {
            const exp = r.flags?.[MOD]?.expires ?? r.flags?.[MOD]?.fleshTerrain?.expires;
            return Number.isFinite(exp) && exp <= now;
        });
        if (old.length) await scene.deleteEmbeddedDocuments("Region", old.map((r) => r.id)).catch((err) => log("Flesh terrain:", err?.message));
    }
}

/* -------------------------------------------- */
/*  A thrall's space: difficult terrain, push   */
/* -------------------------------------------- */

/** Ground movement actions (difficult terrain doesn't slow flying) */
function groundDifficulties() {
    const actions = Object.keys(CONFIG.Token?.movement?.actions ?? { walk: 1, crawl: 1, climb: 1, swim: 1, burrow: 1 });
    return Object.fromEntries(actions.filter((a) => !["fly", "blink", "displace"].includes(a)).map((a) => [a, 2]));
}

/** GM: each thrall's space is difficult terrain, carried along with its token */
export async function createThrallSpaces(scene, tokens) {
    if (!tokens.length) return [];
    const grid = scene.grid?.size ?? canvas.grid?.size ?? 100;
    const datas = tokens.map((token) => ({
        name: t("Thrall.SpaceName", { thrall: token.name }),
        shapes: [{ type: "rectangle", x: token.x, y: token.y, width: (token.width ?? 1) * grid, height: (token.height ?? 1) * grid, rotation: 0 }],
        color: "#5a5a5a",
        highlightMode: "coverage",
        visibility: CONST.REGION_VISIBILITY?.LAYER ?? 0,
        attachment: { token: token.id },
        behaviors: [{ type: "modifyMovementCost", name: t("Thrall.SpaceName", { thrall: token.name }), system: { difficulties: groundDifficulties() } }],
        flags: { [TOOLBELT]: { targetHelper: { skip: true } }, [MOD]: { thrallSpace: { token: token.id } } },
    }));
    return scene.createEmbeddedDocuments("Region", datas);
}

async function removeThrallSpaces(tokenDoc) {
    const scene = tokenDoc?.parent;
    const ids = (scene?.regions ?? []).filter((r) => r.flags?.[MOD]?.thrallSpace?.token === tokenDoc.id).map((r) => r.id);
    if (ids.length) await scene.deleteEmbeddedDocuments("Region", ids);
}

/** A token's rectangle in pixels */
function tokenRect(doc, grid) {
    return { x: doc.x, y: doc.y, w: (doc.width ?? 1) * grid, h: (doc.height ?? 1) * grid };
}

/** The squares a path crosses (sampled every quarter square) */
function pathSquares(points, grid) {
    const keys = new Set();
    for (let i = 0; i < points.length - 1; i++) {
        const a = points[i], b = points[i + 1];
        const steps = Math.max(1, Math.ceil((Math.hypot(b.x - a.x, b.y - a.y) / grid) * 4));
        for (let k = 0; k <= steps; k++) {
            const x = a.x + ((b.x - a.x) * k) / steps;
            const y = a.y + ((b.y - a.y) * k) / steps;
            keys.add(`${Math.floor(x / grid)},${Math.floor(y / grid)}`);
        }
    }
    return keys;
}

/** The centres of a moving token along its path: origin, waypoints passed, destination */
function moverPath(doc, changes, grid) {
    const half = ((doc.width ?? 1) * grid) / 2;
    const centre = (p) => ({ x: p.x + half, y: p.y + half });
    const movement = doc.movement ?? doc._movement ?? null;
    const points = [];
    if (movement?.origin) points.push(centre(movement.origin));
    for (const w of movement?.passed?.waypoints ?? []) points.push(centre(w));
    points.push(centre({ x: changes.x ?? doc.x, y: changes.y ?? doc.y }));
    return points;
}

/** Where a pushed thrall goes: an adjacent free square off the mover's path, farthest from where the mover came from */
export function pushSquare(thrall, mover, path, scene) {
    const grid = scene.grid?.size ?? canvas.grid?.size ?? 100;
    const avoid = pathSquares(path, grid);
    const occupied = (scene.tokens ?? [])
        .filter((t) => t.id !== thrall.id)
        .map((t) => (t.id === mover.id ? tokenRect(mover, grid) : tokenRect(t, grid)));
    const from = path[0] ?? { x: mover.x, y: mover.y };
    const width = scene.dimensions?.width ?? scene.width ?? Infinity;
    const height = scene.dimensions?.height ?? scene.height ?? Infinity;
    const centre = { x: thrall.x + grid / 2, y: thrall.y + grid / 2 };
    const options = [];
    for (const dx of [-1, 0, 1]) {
        for (const dy of [-1, 0, 1]) {
            if (!dx && !dy) continue;
            const spot = { x: thrall.x + dx * grid, y: thrall.y + dy * grid };
            if (spot.x < 0 || spot.y < 0 || spot.x + grid > width || spot.y + grid > height) continue;
            if (avoid.has(`${Math.floor((spot.x + grid / 2) / grid)},${Math.floor((spot.y + grid / 2) / grid)}`)) continue;
            const rect = { x: spot.x, y: spot.y, w: grid, h: grid };
            if (occupied.some((o) => rectsOverlap(o, rect))) continue;
            const target = { x: spot.x + grid / 2, y: spot.y + grid / 2 };
            try {
                const backend = CONFIG.Canvas?.polygonBackends?.move;
                if (backend?.testCollision?.(centre, target, { type: "move", mode: "any" })) continue;
            } catch {
                /* no walls to test */
            }
            options.push({ spot, far: Math.hypot(target.x - from.x, target.y - from.y) });
        }
    }
    options.sort((a, b) => b.far - a.far);
    return options[0]?.spot ?? null;
}

/** GM: a creature that ends its move in a thrall's space pushes the thrall aside */
export async function onTokenMovedOntoThrall(doc, changes, options) {
    if (!setting("necThralls") || !isActiveGM()) return;
    if (changes?.x === undefined && changes?.y === undefined) return;
    if (options?.[MOD]?.push) return;
    const movement = doc.movement ?? null;
    if (movement?.pending?.waypoints?.length) return; // still on its way
    const scene = doc.parent;
    if (!scene) return;
    const grid = scene.grid?.size ?? canvas.grid?.size ?? 100;
    const mine = tokenRect({ x: changes.x ?? doc.x, y: changes.y ?? doc.y, width: doc.width, height: doc.height }, grid);
    const thralls = (scene.tokens ?? []).filter((t) => t.id !== doc.id && thrallInfoOf(t) && rectsOverlap(tokenRect(t, grid), mine));
    if (!thralls.length) return;
    const path = moverPath(doc, changes, grid);
    for (const thrall of thralls) {
        const spot = pushSquare(thrall, { id: doc.id, x: mine.x, y: mine.y, width: doc.width, height: doc.height }, path, scene);
        if (!spot) {
            await ChatMessage.create({
                content: `<div class="pnca-note"><p>${t("Thrall.NoPush", { thrall: esc(thrall.name), mover: esc(doc.name) })}</p></div>`,
                whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
            }).catch(() => {});
            continue;
        }
        const opts = { [MOD]: { push: true } };
        try {
            if (typeof thrall.move === "function") await thrall.move({ x: spot.x, y: spot.y, action: "displace" }, { ...opts, method: "api", autoRotate: false, showRuler: false });
            else await thrall.update({ x: spot.x, y: spot.y }, opts);
        } catch {
            await thrall.update({ x: spot.x, y: spot.y }, opts).catch((err) => log("Pushing a thrall:", err?.message));
        }
    }
}

