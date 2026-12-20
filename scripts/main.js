/**
 * PF2e Nuroch's Class Automation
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

const CLASSES = [Kineticist, Necromancer, Grave, GraveMore];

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
    reg("useButtons", { type: Boolean, default: true });
    reg("bloodMagic", { type: Boolean, default: true });
    reg("showDoubledRolls", { type: Boolean, default: true });

    // Necromancer
    reg("necThralls", { type: Boolean, default: true });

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

/** What other modules can use: the Reaction Prompter runs the class reactions with these */
function buildApi() {
    return {
        enabled: () => on(),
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
        },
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
    const module = game.modules.get(MOD);
    if (module) module.api = { ...(module.api ?? {}), ...buildApi() };
    CONFIG.queries ??= {};
    CONFIG.queries[Q_ASK] = handleAsk;
    CONFIG.queries[Q_GM] = handleGM;
    CONFIG.queries[Necromancer.Q_THRALL] = Necromancer.handleThrallQuery;
    CONFIG.queries[Necromancer.Q_FLESH] = Necromancer.askFleshTerrain;
});

/** Abilities this module applies itself: General Automations leaves their result text to it */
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
        ClassRules.register();
    } catch (err) {
        warn("Could not register the class rules", err);
    }
    try {
        game.modules.get("nurochs-general-automations")?.api?.results?.handled?.(HANDLED);
    } catch (err) {
        warn("Could not tell General Automations which abilities this module handles", err);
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
        if (on()) Core.renderStoredSaves(message, html);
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
        if (!on()) return;
        for (const c of CLASSES) c.onPreCreate?.(message, userId);
    });

    Hooks.on("createChatMessage", async (message, _options, userId) => {
        if (userId === game.user.id && setting("enabled") !== false) BloodMagic.onCast(message).catch((err) => warn("Blood magic", err));
        if (!on()) return;
        if (userId === game.user.id) {
            // General Automations puts the card's self-effect on; follow-ups (Channel Elements) wait for it
            const selfEffectFor = game.modules.get("nurochs-general-automations")?.api?.selfEffectFor;
            const effect = selfEffectFor ? await Promise.resolve(selfEffectFor(message)).catch((err) => warn("Self-effect", err)) : null;
            if (effect) message._pncaSelfEffect = effect;
        }
        for (const c of CLASSES) {
            if (userId === game.user.id) await c.onCreateMine?.(message);
            if (isActiveGM()) await c.onCreateGM?.(message);
        }
    });

    Hooks.on("updateChatMessage", async (message, changes) => {
        if (!on() || !isActiveGM()) return;
        for (const c of CLASSES) await c.onUpdateGM?.(message, changes);
    });

    Hooks.on("createItem", async (item) => {
        if (!on()) return;
        for (const c of CLASSES) await c.onConditionAdded?.(item);
    });

    Hooks.on("deleteItem", async (item, options, userId) => {
        if (!on()) return;
        await Necromancer.onThrallEffectDeleted(item).catch((err) => warn("Thrall", err));
        await GraveMore.onItemDeleted(item).catch((err) => warn("Necromancer", err));
        await KinExtra.onArmorEffectDeleted(item, options, userId);
        await More.onMantleEnded(item, userId).catch((err) => warn(err));
        await More.onDrowningMistEnded(item).catch((err) => warn(err));
        for (const c of CLASSES) {
            await c.onAuraRemoved?.(item);
            await c.onConditionRemoved?.(item);
        }
    });

    Hooks.on("pf2e.startTurn", async (combatant) => {
        if (!on()) return;
        for (const c of CLASSES) await c.onStartTurn?.(combatant);
    });

    Hooks.on("pf2e.endTurn", async (combatant) => {
        if (!on()) return;
        for (const c of CLASSES) await c.onEndTurn?.(combatant);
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
        for (const c of CLASSES) await c.onRegionCreated?.(region);
    });
});
