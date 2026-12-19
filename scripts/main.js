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
    reg("autoSelfEffects", { type: Boolean, default: true });
    reg("useButtons", { type: Boolean, default: true });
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
    reg("kinReactions", { type: Boolean, default: true });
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

Hooks.once("init", () => {
    registerSettings();
    CONFIG.queries ??= {};
    CONFIG.queries[Q_ASK] = handleAsk;
    CONFIG.queries[Q_GM] = handleGM;
    CONFIG.queries[Necromancer.Q_THRALL] = Necromancer.handleThrallQuery;
    CONFIG.queries[Necromancer.Q_FLESH] = Necromancer.askFleshTerrain;
});

Hooks.once("ready", () => {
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
        if (!on()) return;
        if (userId === game.user.id) {
            const effect = await Actions.onSelfEffectCard(message).catch((err) => warn("Self-effect", err));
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
