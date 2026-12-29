# Adding a class: checklist

Every class automated in PF2e Nuroch's Class Automation is done in full across the modules:

1. **Class Automation:** the class's feats and features (actions, passives, daily choices), registered with
   General Automations as automated (`classes.automated`) and, when this module reads their results itself, as handled
   (`results.handled`).
2. **Reaction Prompter:** every reaction the class has. List them from the system's compendiums (feats and features
   with the class trait, shared class feats included), then for each:
   - check what the general prompter already does with its trigger and effect;
   - when it can't tell when the reaction happens or what it does, write it in `class-reactions.js` and add its slug to
     `HANDLED_BY` in `reactions.js`;
   - list any that nothing in the game can detect, so the README says they're left to the table.
3. **General Automations / Spell Automation:** only shared pieces (save cards, damage rows, holding Strikes).
4. Tests for each module touched, lint, the 300px check (UI-GUIDELINES.md), READMEs, feature pages, version bumps.
5. Before building: say where each part goes and ask what to include.
6. Check what the other modules read from General Automations against the real shape (a harness stub with the wrong shape hides a live bug: saveFor gives `outcome`).
