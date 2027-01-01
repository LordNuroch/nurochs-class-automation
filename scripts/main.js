/**
 * Nuroch's Class Automation
 * Class-by-class automation for the PF2e system. Each class lives in its own file; this one wires them up.
 */

import { MOD, setting, warn, isActiveGM, Q_ASK, Q_GM, handleAsk, handleGM } from "./core.js";
import * as Core from "./core.js";
import * as Kineticist from "./kineticist.js";
import * as KinExtra from "./kin-extra.js";
import * as Actions from "./actions.js";
import * as More from "./kin-more.js";
import * as Necromancer from "./necromancer.js";
import * as Grave from "./grave.js";
import * as GraveMore from "./grave-more.js";
import * as ClassRules from "./class-rules.js";
import * as BloodMagic from "./blood-magic.js";
import * as Commander from "./commander.js";
import * as CommanderMore from "./commander-more.js";
import * as Fighter from "./fighter.js";
import * as Bard from "./bard.js";

const CLASSES = [Kineticist, Necromancer, Grave, GraveMore, Commander, Fighter, Bard];
/** Which class each part of this module belongs to (its "Class:" switch in the settings) */
const CLASS_OF = new Map([[Kineticist, "kineticist"], [Necromancer, "necromancer"], [Grave, "necromancer"], [GraveMore, "necromancer"], [Commander, "commander"], [Fighter, "fighter"], [Bard, "bard"]]);
/** The GM's per-character panel (General Automation) switched Class Automation off for this character */
export const classOffFor = (doc) => globalThis.NurochAutomation?.on?.(doc?.actor ?? doc, "class") === false;

/** Every class with a switch: the fully automated ones, then those with some class features automated */
export const CLASS_SWITCHES = ["kineticist", "necromancer", "commander", "fighter", "bard", "barbarian", "champion", "inventor", "investigator", "monk", "ranger", "sorcerer", "swashbuckler"];
const switchKey = (cls) => `class${cls[0].toUpperCase()}${cls.slice(1)}`;

/** Is this class's automation switched on? (A class with no switch, or an unknown one, counts as on) */
export function classOn(cls) {
    if (!cls) return true;
    try {
        return game.settings.get(MOD, switchKey(cls)) !== false;
    } catch {
        return true;
    }
}
const activeClasses = () => CLASSES.filter((c) => classOn(CLASS_OF.get(c)));

function registerSettings() {
    const reg = (key, data) =>
        game.settings.register(MOD, key, {
            name: `${MOD}.Settings.${key}.name`,
            hint: `${MOD}.Settings.${key}.hint`,
            scope: "world",
            config: true,
            ...data,
        });

    reg("enabled", { type: Boolean, default: true });
    // One switch per class (a reload applies it everywhere, General Automation and Reaction Automation included)
    for (const cls of CLASS_SWITCHES) {
        game.settings.register(MOD, switchKey(cls), {
            name: game.i18n.format(`${MOD}.Settings.classSwitch.name`, { name: game.i18n.localize(`${MOD}.Classes.${cls}`) }),
            hint: game.i18n.format(`${MOD}.Settings.classSwitch.hint`, { name: game.i18n.localize(`${MOD}.Classes.${cls}`) }),
            scope: "world",
            config: true,
            type: Boolean,
            default: true,
            requiresReload: true,
        });
    }
    // Translations aren't loaded yet at init: name the switches once they are
    Hooks.once("i18nInit", () => {
        for (const cls of CLASS_SWITCHES) {
            const s = game.settings.settings.get(`${MOD}.${switchKey(cls)}`);
            if (!s) continue;
            const name = game.i18n.localize(`${MOD}.Classes.${cls}`);
            s.name = game.i18n.format(`${MOD}.Settings.classSwitch.name`, { name });
            s.hint = game.i18n.format(`${MOD}.Settings.classSwitch.hint`, { name });
        }
    });
    reg("useButtons", { type: Boolean, default: true });
    reg("bloodMagic", { type: Boolean, default: true });
    reg("showDoubledRolls", { type: Boolean, default: true });

    // Necromancer
    reg("necThralls", { type: Boolean, default: true });

    // Commander
    reg("cmdSquad", { type: Boolean, default: true });
    reg("cmdTactics", { type: Boolean, default: true });
    reg("cmdSignalDialog", { type: Boolean, default: true });
    reg("cmdBanner", { type: Boolean, default: true });
    reg("cmdStrikeFeats", { type: Boolean, default: true });
    reg("cmdPrepared", { type: Boolean, default: true });
    reg("cmdAdaptive", { type: Boolean, default: true });
    reg("cmdRapidAssessment", { type: Boolean, default: true });
    reg("cmdBallista", { type: Boolean, default: true });
    reg("cmdSeekDestroy", { type: Boolean, default: true });
    reg("cmdScreen", { type: Boolean, default: true });
    reg("cmdTalmandor", { type: Boolean, default: true });
    reg("cmdPassage", { type: Boolean, default: true });
    reg("cmdGuillotine", { type: Boolean, default: true });

    // Bard
    for (const key of ["bardFollowUps", "bardAreas", "bardCallResponse", "bardTriumphant", "bardEffortless", "bardDaily", "bardMasquerade", "bardInspirationalFocus", "bardFeats"]) reg(key, { type: Boolean, default: true });

    // Fighter
    reg("ftrStrikes", { type: Boolean, default: true });
    reg("ftrMulti", { type: Boolean, default: true });
    reg("ftrPassives", { type: Boolean, default: true });
    reg("ftrFlexibility", { type: Boolean, default: true });

    // Kineticist
    reg("kinBlastAutoRoll", { type: Boolean, default: true });
    reg("kinBlastApply", { type: Boolean, default: true });
    reg("kinCriticalBlast", { type: Boolean, default: true });
    reg("kinSaves", { type: Boolean, default: true });
    reg("kinSaveDamage", { type: Boolean, default: true });
    reg("kinExtraDamage", { type: Boolean, default: true });
    reg("kinEffects", {
        type: String,
        default: "all",
        choices: {
            all: `${MOD}.Settings.kinEffects.all`,
            criticalFailure: `${MOD}.Settings.kinEffects.criticalFailure`,
            off: `${MOD}.Settings.kinEffects.off`,
        },
    });
    reg("kinPlainConditions", { type: Boolean, default: true });
    reg("kinRollNpcSaves", { type: Boolean, default: true });
    reg("kinPrivateNpcSaves", { type: Boolean, default: true });
    reg("kinOneSaveCard", { type: Boolean, default: true });
    reg("kinAreaTargets", { type: Boolean, default: true });
    reg("kinImpulseAttacks", { type: Boolean, default: true });
    reg("kinHealing", { type: Boolean, default: true });
    reg("kinImpulseJunction", { type: Boolean, default: true });
    reg("kinOverflow", {
        type: String,
        default: "deferred",
        choices: {
            deferred: `${MOD}.Settings.kinOverflow.deferred`,
            immediate: `${MOD}.Settings.kinOverflow.immediate`,
            off: `${MOD}.Settings.kinOverflow.off`,
        },
    });
    reg("kinAuraWarnings", { type: Boolean, default: true });
    reg("kinStancesEnd", { type: Boolean, default: true });
    reg("kinAuraKnockedOut", { type: Boolean, default: true });
    reg("kinAuraStances", { type: Boolean, default: true });
    reg("kinAutoRollDamage", { type: Boolean, default: true });
    reg("kinWeaponInfusion", { type: Boolean, default: true });
    reg("kinChainInfusion", { type: Boolean, default: true });
    reg("kinTwoElement", { type: Boolean, default: true });
    reg("kinSustain", { type: Boolean, default: true });
    reg("kinImperiousAura", { type: Boolean, default: true });
    reg("kinMagneticField", { type: Boolean, default: true });
    reg("kinDesertWind", { type: Boolean, default: true });
    reg("kinAirShroud", { type: Boolean, default: true });
    reg("kinDrowningMist", { type: Boolean, default: true });
    reg("kinAuraRing", { type: Boolean, default: true, scope: "client" });
    reg("classRecallRepeatDc", { type: Boolean, default: true });
    reg("classRecallHarderSkills", { type: Boolean, default: true });
    reg("kinOverflowWarning", { type: Boolean, default: true });
    reg("kinDamageWait", { type: Number, default: 60, range: { min: 0, max: 300, step: 5 } });
    reg("kinChannelFreeAction", { type: Boolean, default: true });
    reg("kinVariantPrompt", { type: Boolean, default: true });
    reg("kinUseEffects", { type: Boolean, default: true });
    reg("kinArmor", { type: Boolean, default: true });
    reg("kinMovement", { type: Boolean, default: true });
    reg("kinAreas", { type: Boolean, default: true });
    reg("kinHazardTargets", {
        type: String,
        default: "all",
        choices: {
            all: `${MOD}.Settings.kinHazardTargets.all`,
            enemies: `${MOD}.Settings.kinHazardTargets.enemies`,
        },
    });
    reg("kinDamageTriggers", { type: Boolean, default: true });
    reg("kinStanceTargets", {
        type: String,
        default: "enemies",
        choices: {
            enemies: `${MOD}.Settings.kinStanceTargets.enemies`,
            all: `${MOD}.Settings.kinStanceTargets.all`,
        },
    });
}

const on = () => {
    try {
        return !!setting("enabled");
    } catch {
        return false;
    }
};

/** What other modules can use: the Reaction Automation runs the class reactions with these */
function buildApi() {
    return {
        enabled: () => on(),
        /** Is this class's automation switched on? */
        classOn: (cls) => on() && classOn(cls),
        setting: (key) => {
            try {
                return game.settings.get(MOD, key);
            } catch {
                return undefined;
            }
        },
        kit: {
            askOwner: Core.askOwner,
            asGM: Core.asGM,
            onAsk: Core.onAsk,
            onGM: Core.onGM,
            postNote: Core.postNote,
            confirmDialog: Core.confirmDialog,
            choose: Core.choose,
            tokenOf: Core.tokenOf,
            isEnemyOf: Core.isEnemyOf,
            isPlayerCreature: Core.isPlayerCreature,
            distanceBetween: Core.distanceBetween,
            roundKey: Core.roundKey,
            rollAndApply: Core.rollAndApply,
            addEffectFromUuid: Core.addEffectFromUuid,
            // Kineticist
            auraActive: Kineticist.auraActive,
            stanceEffect: Kineticist.stanceEffect,
            attackerFrom: KinExtra.attackerFrom,
            instancesOf: KinExtra.instancesOf,
            // Necromancer
            hasFeat: Necromancer.hasFeat,
            slugOf: Necromancer.slugOf,
            thrallsOf: Necromancer.thrallsOf,
            thrallInfoOf: Necromancer.thrallInfoOf,
            thrallCandidates: Necromancer.thrallCandidates,
            destroyThrall: Necromancer.destroyThrall,
            createThrallsAt: Necromancer.createThrallsAt,
            placeThralls: Necromancer.placeThralls,
            thrallArt: Necromancer.thrallArt,
            grimFascinationOf: Necromancer.grimFascinationOf,
            casterSpellStats: Necromancer.casterSpellStats,
            isSpellCastMessage: Necromancer.isSpellCastMessage,
            spellOf: Necromancer.spellOf,
            feetApart: Grave.feetApart,
            pickThrall: Grave.pickThrall,
            createNecroRegion: GraveMore.createNecroRegion,
            freeSquaresAround: GraveMore.freeSquaresAround,
            rollSave: GraveMore.rollSave,
            heal: GraveMore.heal,
            degreeName: GraveMore.degreeName,
            // Commander
            isCommander: Commander.isCommander,
            squadOf: Commander.squadOf,
            bannerOf: Commander.bannerOf,
            inBanner: Commander.inBanner,
            alliesInBanner: Commander.alliesInBanner,
            bannerActive: Commander.bannerActive,
        },
        fighter: { pickFlexibility: Fighter.pickFlexibility },
        commander: { pickTactics: CommanderMore.pickTactics, pickSquad: Commander.pickSquad, bannerLost: Commander.bannerLost, squadOf: Commander.squadOf, bannerOf: Commander.bannerOf },
        // places to hook in
        afterDamageHandlers: Core.afterDamageHandlers,
        deathHandlers: Necromancer.deathHandlers,
        destroyHandlers: Necromancer.destroyHandlers,
        moveHandlers: Necromancer.moveHandlers,
        mineMessageHandlers: Necromancer.mineMessageHandlers,
        gmMessageHandlers: Necromancer.gmMessageHandlers,
        featUseHandlers: Necromancer.featUseHandlers,
    };
}

Hooks.once("init", () => {
    registerSettings();
    globalThis.NurochSettingsWindow?.install({
        module: MOD,
        title: `${MOD}.SettingsWindow.title`,
        categories: [
            { id: "general", label: `${MOD}.SettingsWindow.Cat.general`, match: /^(class[A-Z]|useButtons$|showDoubledRolls$)/ },
            { id: "bard", label: `${MOD}.SettingsWindow.Cat.bard`, match: /^bard/ },
            { id: "commander", label: `${MOD}.SettingsWindow.Cat.commander`, match: /^cmd/ },
            { id: "fighter", label: `${MOD}.SettingsWindow.Cat.fighter`, match: /^ftr/ },
            { id: "kinBlast", label: `${MOD}.SettingsWindow.Cat.kinBlast`, keys: ["kinBlastAutoRoll", "kinBlastApply", "kinCriticalBlast", "kinChannelFreeAction", "kinWeaponInfusion", "kinChainInfusion", "kinTwoElement", "kinImpulseJunction"] },
            { id: "kinAura", label: `${MOD}.SettingsWindow.Cat.kinAura`, keys: ["kinAuraWarnings", "kinStancesEnd", "kinAuraKnockedOut", "kinAuraStances", "kinStanceTargets", "kinImperiousAura", "kinMagneticField", "kinDesertWind", "kinAirShroud", "kinDrowningMist", "kinAuraRing"] },
            { id: "kineticist", label: `${MOD}.SettingsWindow.Cat.kineticist`, match: /^kin/ },
            { id: "necromancer", label: `${MOD}.SettingsWindow.Cat.necromancer`, match: /^nec/ },
            { id: "sorcerer", label: `${MOD}.SettingsWindow.Cat.sorcerer`, keys: ["bloodMagic"] },
        ],
    });
    const module = game.modules.get(MOD);
    if (module) module.api = { ...(module.api ?? {}), ...buildApi() };
    CONFIG.queries ??= {};
    CONFIG.queries[Q_ASK] = handleAsk;
    CONFIG.queries[Q_GM] = handleGM;
    CONFIG.queries[Necromancer.Q_THRALL] = Necromancer.handleThrallQuery;
    CONFIG.queries[Necromancer.Q_FLESH] = Necromancer.askFleshTerrain;
});

/** Abilities this module applies itself: General Automation leaves their result text to it */
/** Class abilities automated by the rules in class-rules.js */

/** Commander feats whose save and results General Automation reads from their text */
const COMMANDER_TEXT_SLUGS = ["demand-surrender", "mercenary-reversal", "standard-bearers-sacrifice", "defensive-swap"];

/** The kineticist's among HANDLED (the rest are the necromancer's) */
const KIN_SLUGS = new Set(["deflecting-wave", "consume-power", "calcifying-sand", "volcanic-escape", "lightning-rod", "spines"]);

const HANDLED = [
    "create-thrall", "bloody-tendrils", "skeletal-lancers", "recurring-nightmare", "conglomerate-of-limbs", "perfected-thrall",
    "living-graveyard", "zombie-horde", "flesh-tsunami", "blossoming-gore", "life-tap", "bony-barrage", "necrotic-bomb", "bone-spear",
    "deathly-scream", "dead-weight", "blood-infusion", "muscle-barrier", "song-of-the-soul", "bind-heroic-spirit", "temporary-possession",
    "calcification", "reanimate-foe", "thick-skin", "march-of-the-dead", "bone-burst", "final-spite", "poison-drinker", "body-shield",
    "inevitable-return", "blood-pool", "ectoplasmic-aura", "corrupted-ground", "hallowed-earth", "sanguine-mastery", "draining-strike",
    "collateral-reinforcement", "wings-of-bone-and-sinew", "osteo-armaments", "reclaim-power", "consume-thrall", "amalgamate",
    "instant-army", "instinctual-creation", "become-as-spirit", "reinforced-skeleton", "vampiric-spell", "infuse-void", "overburdening-spell",
    "deflecting-wave", "consume-power", "calcifying-sand", "volcanic-escape", "spines", "lightning-rod", "thrall-charge", "sanguine-transference",
    "reach-of-the-dead", "beckoning-dirge", "grave-focus", "power-hungry", "mobile-thralls", "the-hallowed-dead", "the-unholy-dead",
];

Hooks.once("ready", () => {
    try {
        ClassRules.register(classOn);
    } catch (err) {
        warn("Could not register the class rules", err);
    }
    try {
        const general = game.modules.get("nurochs-general-automations")?.api;
        // Only the classes switched on are registered: General Automation leaves a switched-off class alone entirely
        const nec = classOn("necromancer");
        const kin = classOn("kineticist");
        const necHandled = HANDLED.filter((slug) => (KIN_SLUGS.has(slug) ? kin : nec));
        general?.results?.handled?.([...necHandled, ...(classOn("commander") ? Commander.HANDLED : []), ...(classOn("fighter") ? Fighter.HANDLED : []), ...(classOn("bard") ? Bard.HANDLED : [])]);
        general?.classes?.automated?.([
            ...necHandled, ...ClassRules.activeSlugs(classOn), ...(classOn("commander") ? [...Commander.HANDLED, ...COMMANDER_TEXT_SLUGS] : []), ...(classOn("fighter") ? Fighter.HANDLED : []), ...(classOn("bard") ? Bard.HANDLED : []),
        ]);
        general?.classes?.automatedClass?.([...(kin ? ["kineticist"] : []), ...(nec ? ["necromancer"] : [])]);
        // The damage these abilities deal is applied here, so General Automation doesn't apply it again
        general?.classes?.appliesDamage?.(classOn("commander") ? ["cry-havoc", "rallying-banner", "valkyries-charge", "sanguine-revitalization"] : [], nec ? ["necromancer"] : []);
        // Impulses: this module applies the damage of save impulses, attack impulses, Elemental Blast and healing; any
        // other impulse damage (Rouse the Forest's Fury's trees) is left to General Automation's damage rows
        if (kin)         general?.classes?.appliesDamageIf?.((item, message) => {
            if (!(item?.system?.traits?.value ?? []).includes("impulse")) return null;
            const ctx = message?.flags?.pf2e?.context ?? {};
            const text = String(item.system?.description?.value ?? "");
            const healing = (message?.rolls?.[0]?.kinds instanceof Set && message.rolls[0].kinds.has("healing")) || /healing/.test(message?.rolls?.[0]?.formula ?? "");
            return /@Check\[(?:fortitude|reflex|will)/i.test(text) || ctx.sourceType === "attack" || (ctx.options ?? []).includes("action:elemental-blast") || healing;
        });
    } catch (err) {
        warn("Could not tell General Automation which abilities this module handles", err);
    }
    if (game.system?.id !== "pf2e") return;
    try {
        Kineticist.wrapBlastAttack();
    } catch (err) {
        warn("Could not hook Elemental Blast", err);
    }
    try {
        Grave.registerCastWrapper();
    } catch (err) {
        warn("Could not hook spellcasting", err);
    }
    try {
        KinExtra.wrapApplyDamage();
    } catch (err) {
        warn("Could not hook damage", err);
    }
    KinExtra.seedPositions();
    Hooks.on("canvasReady", () => KinExtra.seedPositions());
    Hooks.on("createToken", (doc) => KinExtra.onTokenCreated(doc));
    Hooks.on("updateToken", (doc, changes, options) => (on() ? KinExtra.onTokenMoved(doc, changes, options) : undefined));
    Hooks.on("deleteRegion", (region) => {
        if (on()) KinExtra.onRegionDeleted(region);
    });
    Hooks.on("renderChatMessageHTML", (message, html) => {
        if (!on()) return;
        try {
            Commander.renderTactic(message, html);
        } catch (err) {
            warn("Tactic card", err);
        }
        try {
            if (classOn("bard")) Bard.renderCard(message, html);
        } catch (err) {
            warn("Bard card", err);
        }
    });
    // Commander: the squad picker on the sheet, and at daily preparations
    Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => (on() ? Commander.headerButtons(sheet, buttons) : undefined));
    Hooks.on("getHeaderControlsActorSheetV2", (app, controls) => (on() ? Commander.headerControls(app, controls) : undefined));
    Hooks.on("pf2e.restForTheNight", (actor) => {
        if (!on() || classOffFor(actor)) return;
        Commander.onRest(actor).catch((err) => warn("Squad", err));
        Fighter.onRest(actor).catch((err) => warn("Combat Flexibility", err));
        if (classOn("bard")) Bard.onRest(actor).catch((err) => warn("Bard daily preparations", err));
    });
    // Fighter: Bravery lowers frightened as it's gained; Shatter Defenses' off-guard ends with frightened
    Hooks.on("preCreateItem", (item, data) => (on() && !classOffFor(item.parent) ? Fighter.onPreCreateItem(item, data) : undefined));
    Hooks.on("preUpdateItem", (item, changes) => (on() && !classOffFor(item.parent) ? Fighter.onPreUpdateItem(item, changes) : undefined));
    Hooks.on("deleteItem", (item) => {
        if (on()) Fighter.onDeleteItem(item).catch((err) => warn("Shatter Defenses", err));
    });
    Hooks.on("renderCharacterSheetPF2e", (sheet, html) => {
        if (!on()) return;
        Actions.addUseButtons(sheet, html);
        More.markOverflowButtons(sheet, html);
    });

    // The kinetic aura on the map, where the system's own ring isn't showing
    Hooks.on("refreshToken", (token) => {
        if (on()) More.drawAuraRing(token);
    });
    const refreshRings = (item) => {
        const actor = item?.actor;
        if (!on() || item?.type !== "effect" || !actor?.isOfType?.("character")) return;
        for (const token of actor.getActiveTokens?.(true, false) ?? []) More.drawAuraRing(token);
    };
    Hooks.on("createItem", refreshRings);
    Hooks.on("deleteItem", refreshRings);

    // Overflow: confirm before an overflow impulse ends the kinetic aura and an aura stance with it
    try {
        const target = "CONFIG.Item.documentClass.prototype.toMessage";
        const overflowWrapper = async function (wrapped, ...args) {
            try {
                if (on() && !(await More.confirmOverflow(this))) return null;
            } catch (err) {
                warn("Overflow warning", err);
            }
            return wrapped(...args);
        };
        if (globalThis.libWrapper) libWrapper.register(MOD, target, overflowWrapper, "MIXED");
        else {
            const proto = CONFIG.Item.documentClass.prototype;
            const original = proto.toMessage;
            proto.toMessage = function (...args) {
                return overflowWrapper.call(this, original.bind(this), ...args);
            };
        }
    } catch (err) {
        warn("Could not hook posting items", err);
    }
    Hooks.on("updateItem", (item, changes, options, userId) => {
        if (on()) KinExtra.onImpulseShieldUpdated(item, changes, options, userId);
    });

    Hooks.on("preCreateChatMessage", (message, _data, _options, userId) => {
        if (!on() || classOffFor(message.actor)) return;
        for (const c of activeClasses()) c.onPreCreate?.(message, userId);
    });

    Hooks.on("createChatMessage", async (message, _options, userId) => {
        if (classOffFor(message.actor)) return;
        if (userId === game.user.id && setting("enabled") !== false && classOn("sorcerer")) BloodMagic.onCast(message).catch((err) => warn("Blood magic", err));
        if (!on()) return;
        if (userId === game.user.id) {
            // General Automation puts the card's self-effect on; follow-ups (Channel Elements) wait for it
            const selfEffectFor = game.modules.get("nurochs-general-automations")?.api?.selfEffectFor;
            const effect = selfEffectFor ? await Promise.resolve(selfEffectFor(message)).catch((err) => warn("Self-effect", err)) : null;
            if (effect) message._pncaSelfEffect = effect;
        }
        // every Recall Knowledge at a creature counts (Rapid Assessment, True Hypercognition show the count)
        if (isActiveGM()) await Core.onRecallMessage(message).catch((err) => warn("Recall Knowledge count", err));
        for (const c of activeClasses()) {
            if (userId === game.user.id) await c.onCreateMine?.(message);
            if (isActiveGM()) await c.onCreateGM?.(message);
        }
    });

    Hooks.on("updateChatMessage", async (message, changes) => {
        if (!on() || !isActiveGM() || classOffFor(message.actor)) return;
        for (const c of activeClasses()) await c.onUpdateGM?.(message, changes);
    });

    Hooks.on("createItem", async (item) => {
        if (!on() || classOffFor(item.parent)) return;
        for (const c of activeClasses()) await c.onConditionAdded?.(item);
    });

    Hooks.on("deleteItem", async (item, options, userId) => {
        if (!on()) return;
        await Necromancer.onThrallEffectDeleted(item).catch((err) => warn("Thrall", err));
        await GraveMore.onItemDeleted(item).catch((err) => warn("Necromancer", err));
        await KinExtra.onArmorEffectDeleted(item, options, userId);
        await More.onMantleEnded(item, userId).catch((err) => warn(err));
        await More.onDrowningMistEnded(item).catch((err) => warn(err));
        for (const c of activeClasses()) {
            await c.onAuraRemoved?.(item);
            await c.onConditionRemoved?.(item);
        }
    });

    Hooks.on("pf2e.startTurn", async (combatant) => {
        if (!on() || classOffFor(combatant?.actor)) return;
        for (const c of activeClasses()) await c.onStartTurn?.(combatant);
    });

    Hooks.on("pf2e.endTurn", async (combatant) => {
        if (!on() || classOffFor(combatant?.actor)) return;
        for (const c of activeClasses()) await c.onEndTurn?.(combatant);
    });

    // Necromancer: thralls at 0 HP, destroyed thralls, a thrall's space, Flesh terrain running out
    Hooks.on("updateActor", (actor, changes) => {
        if (on()) Necromancer.onThrallHp(actor, changes).catch((err) => warn("Thrall", err));
    });
    Hooks.on("deleteToken", (tokenDoc, options, userId) => {
        if (on()) Necromancer.onThrallTokenDeleted(tokenDoc, options, userId).catch((err) => warn("Thrall", err));
    });
    Hooks.on("updateToken", (doc, changes, options) => {
        if (!on()) return;
        Necromancer.onTokenMovedOntoThrall(doc, changes, options).catch((err) => warn("Thrall", err));
        GraveMore.onTokenMoved(doc, changes, options).catch((err) => warn("Necromancer", err));
    });
    Hooks.on("updateWorldTime", () => {
        if (on()) Necromancer.expireFleshTerrain().catch((err) => warn("Thrall", err));
    });

    Hooks.on("createRegion", async (region) => {
        if (!on()) return;
        for (const c of activeClasses()) await c.onRegionCreated?.(region);
    });
});
