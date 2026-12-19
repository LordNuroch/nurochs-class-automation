/**
 * Every Kineticist action gets a Use button on the character sheet (the system only shows one for actions with a
 * self-effect, a frequency or crafting). Self-effects going on by themselves moved to Nuroch's General Automations.
 */

import { setting, t } from "./core.js";

/* -------------------------------------------- */
/*  Use buttons on the character sheet          */
/* -------------------------------------------- */

function glyphFor(item) {
    const type = item.system?.actionType?.value;
    if (type === "reaction") return "R";
    if (type === "free") return "F";
    const n = Number(item.system?.actions?.value) || 1;
    return String(Math.min(3, n));
}

function wantsUseButton(item) {
    if (!item || !["action", "feat"].includes(item.type)) return false;
    const traits = item.system?.traits?.value ?? [];
    if (!traits.includes("kineticist") && !traits.includes("impulse")) return false;
    return ["action", "reaction", "free"].includes(item.system?.actionType?.value);
}

export function addUseButtons(sheet, html) {
    if (!setting("useButtons")) return;
    const root = html instanceof HTMLElement ? html : html?.[0] ?? sheet?.element?.[0] ?? sheet?.element;
    const actor = sheet?.actor;
    if (!root?.querySelectorAll || !actor?.isOwner) return;
    for (const row of root.querySelectorAll("li.action.item[data-item-id]")) {
        const item = actor.items.get(row.dataset.itemId);
        if (!wantsUseButton(item)) continue;
        const group = row.querySelector(".button-group");
        if (!group || group.querySelector(".use-action")) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "use-action pnca-use";
        button.innerHTML = `<span>${game.i18n.localize("PF2E.Action.Use")}</span><span class="action-glyph">${glyphFor(item)}</span>`;
        button.dataset.tooltip = t("Use.Tooltip");
        button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            game.pf2e?.rollItemMacro?.(item.uuid, event);
        });
        group.append(button);
    }
}
