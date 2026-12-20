# PF2e Nuroch's Class Automation

Class automation for the Pathfinder 2e system on Foundry VTT (V13–V14): the Kineticist and the Necromancer's
thralls. More classes will be added as their own files under `scripts/`.

Requires **libWrapper** and **Nuroch's General Automations** (saves on one card, player save prompts, placing areas,
Hero Point rerolls and GM adjustments, self-effects on use). The class reactions (Deflecting Wave, Inevitable Return,
Bone Burst and the rest) are run by **PF2e Nuroch's Reaction Prompter** 1.4.0 or later, using this module; without it
they aren't offered. Damage applied here can still be Shield Blocked.

## Working with General Automations' ability results

General Automations 1.5.0 applies the results written in an ability's text. The abilities this module automates
itself (thralls, grave spells, Necromancer feats, kineticist reactions) are left to it, so nothing is applied twice.

## Using actions (every class)

- **Self-effects go on by themselves** (done by Nuroch's General Automations). Channel Elements' free blast waits for its aura to be on.
- **Use buttons:** every Kineticist action and impulse gets a **Use** button on the character sheet's Actions tab. The system only shows one for actions with an effect, a frequency or crafting. Use runs the whole automation: area placement, damage, saves, junctions, overflow. The picture still just posts the description to chat.

## Kineticist

### Channel Elements
After the aura is up, you're offered the free action that comes with Channel Elements:
- a **1-action Elemental Blast**: pick the element, the damage type and melee or ranged, and it uses your current target;
- or one of your **1-action stance impulses**.

### Elemental Blast
- **Damage rolls itself** on a hit or critical hit. The system doubles a critical in the roll itself.
- **Damage is applied** to the target.
- **Critical blast junctions** the system only writes as notes:
  - Earth: knocked Prone (or a note to descend if the target is airborne).
  - Wood: Immobilized, with a note about the DC 10 escape.
  - Air: you choose to push the target 5 or 10 feet, and it's moved (stopping at walls).
  - Earth against an airborne target: you choose how far it descends, and its elevation drops.
- Fire, metal and water critical blasts are already part of the system's damage roll.

### Impulses with saves (Scorching Column, Tremor, Shard Strike, Tumbling Lumber, Calcifying Sand…)
- **NPC saves are rolled** for targeted creatures. They're also rolled for every creature inside the impulse's
  area when the area is placed (the kineticist is left out).
- **Players always roll their own saves.** Player characters and familiars (even ones only the GM owns) and anything a
  player owns are never rolled for. They're prompted instead (by General Automations), and
  so are the saves from Winter Sleet's ice (Reflex or Acrobatics), Drifting Pollen, Rain of Rust, Turn the Wheel of
  Seasons and Infinite Expanse. The prompt goes to the GM when the player isn't logged in. Effects from the result
  (prone, sickened…) are applied when the player rolls.
- **All saves on one card:** those NPC saves go on the impulse's own card (Target Helper's save section if it has one,
  otherwise a Saves list on the card) instead of a card each. Players' prompted saves join them when General Automations
  is installed. Setting: "Kineticist: all saves on the impulse's card".
- **Damage is applied by save result**:
  - Basic saves: none, half, full or double.
  - Written-out results: Tumbling Lumber, Weight of Stone, Solar Detonation…
  - The save and the damage roll can come in either order.
  - **Area impulses (Hail of Splinters, Scorching Column, Tremor…)** roll their damage last: you place the area first,
    the NPCs in it roll their saves and the players are prompted for theirs, and the damage is rolled once every save
    is in. If someone hasn't saved after **Kineticist: wait for saves** (60 seconds by default), the damage is rolled
    anyway and their save still applies when it comes. If you cancel the placement, nothing is rolled; use the card's
    Place button or damage link instead.
  - A doubled critical failure is posted in chat.
- **Extra damage on a failure or critical failure** is rolled and applied: Shard Strike's bleed, Rain of Rust's
  persistent damage, Winter's persistent cold. Damage that applies only to some creatures (Retch Rust's "a metal
  creature that fails…") becomes a note to the GM.
- **Conditions by result**: Prone (Tremor, Blazing Wave), Clumsy 1 until your next turn (Spines), Slowed or Petrified
  until the end of its next turn (Calcifying Sand), Immobilized (Hell of 1,000,000 Needles)… The timing follows the
  text: "until your next turn" runs from your turn, "until the end of its next turn" from the target's.
- **Variants** (Shard Strike's Shards or Spines) are worked out from the damage you rolled.
- **Repeating damage** (Rain of Rust each turn, Hell of 1,000,000 Needles when Sustained) pairs each new damage roll
  with each creature's new save, so nothing is applied twice.

### Impulse attacks (Magnetic Pinions, Elemental Artillery, Whirling Grindstone, Molten Wire)
The damage roll is applied to every creature hit, doubled on a critical hit.

### Healing impulses (Ocean's Balm, Fresh Produce, Dash of Herbs…)
The healing roll is applied to the creature you targeted when you rolled it.

### Impulse junctions
These trigger on a 2-action impulse or a 2-action Elemental Blast, once per round (out of combat, every time).
If more than one element qualifies, you're asked which one.

- **Earth:** +1 AC until your next turn.
- **Wood:** temporary HP.
- **Metal:** asks for acid, electricity or piercing. Until your next turn, a creature that hits you with an unarmed
  attack or a non-reach melee weapon automatically takes half your level in damage. Touches are up to you.
- **Air and water:** a reminder in chat.
- **Fire:** handled by the system.

### Infusions
- **Weapon Infusion:** your next Elemental Blast asks for its weapon shape (a melee trait, or one of the three ranged
  options) and damage type before the attack. The sheet's toggle is set for you, and Weapon Infusion ends once that
  blast's damage is rolled (or right away on a miss).
- **Chain Infusion:** when your next blast hits, you're offered the next blast from the creature you hit: every
  creature within the blast's range of it that hasn't been targeted yet. Each blast after the first is ranged and adds
  your multiple attack penalty, up to 5 blasts. When the chain ends, damage is rolled once and applied to every
  creature hit: doubled on a critical hit, and a melee first blast's Strength only counts for that first creature.
- **Two-Element Infusion:** your next blast asks for the second element, its damage type, and which element gets the
  odd point. The blast uses the better range and damage die and gains both elements' traits, so both elements'
  critical blasts apply. The damage card notes the split, and when the damage is applied automatically, half is each
  element's type. (Applying it with the system's own damage buttons deals it all as the first element's type.)
- Only the last infusion you use counts. If your next action isn't an Elemental Blast, or your turn ends, it's gone.

### Sustaining impulses and the start of your turn
- **Sustain reminder:** impulses you can Sustain (Scorching Column, walls, Furnace Form, Stepping Stones…) are kept
  track of. At the start of your turn you get one prompt: Sustain (1 action) or Dismiss each one. One you don't
  Sustain ends at the end of your turn, and none can be Sustained past its maximum duration (1 minute and so on).
  Sustaining also keeps its area on the map; dismissing removes the area and the effects it gave.
- **Effortless Impulse:** the same prompt lets you Sustain one of them for free.
- **Imperious Aura:** the prompt offers your aura stance impulses as a free action (when your aura is on).
- **Magnetic Field:** choose the polarity when you use it, and switch it in the prompt at the start of your turn.

### Kinetic aura on the map
- The system draws your kinetic aura only during an encounter, or while the token is hovered or selected, and only on
  scenes with token vision. Outside those times this module draws it instead (in your element's colour), so you can
  always see who's inside. It's a per-player setting.

### Kinetic aura, overflow, stances
- **Overflow warning:** before you use an overflow impulse that would end your aura while you're in an aura stance,
  you're asked to confirm, and its Use button on the sheet is outlined with a tooltip naming the stance.
- **Overflow:** using an overflow impulse deactivates the kinetic aura. By default this happens once the impulse
  is done (your next action or the end of your turn), so the fire aura junction's weakness and your stances still
  count for that impulse. An Elemental Blast after an overflow impulse is refused. A second overflow impulse in
  one round is flagged.
- **Warning:** you're warned when you use an impulse without an active aura.
- **Stance impulses end** when the aura deactivates.
- **Knocked out** (unconscious or dying): the aura deactivates.

### Aura stances
- **Thermal Nimbus:** a creature starting its turn in your aura takes the damage.
- **Crowned in Tempest's Fury:** a creature ending its turn in your aura takes 2d12 electricity damage.
- **Drifting Pollen:** a creature ending its turn in your aura rolls Fortitude. On a failure it's Sickened 1, or
  Sickened 2 on a critical failure, and Dazzled until it's no longer sickened.
- By default these only affect enemies. A setting switches them to every creature, as written.
- **Moving in:** a creature that moves into your aura on its turn is affected too (Thermal Nimbus and Crowned in Tempest's Fury once per turn, Drifting Pollen once per round).

### Using impulses
- **Damage rolls itself** when you use an impulse, through the system's own link, so junction dice, stances and
  item bonuses apply. Impulse attacks roll on their first hit. Healing impulses roll right away.
- **Options are asked for:** Shard Strike's Shards or Spines, Turn the Wheel of Seasons' starting season,
  Dash of Herbs' malady (injuries heal with d10s).
- **Linked effects are applied** to your targets, or to you if there are none: Spike Skin, Born to the Trees,
  Eternal Torch, Cyclonic Ascent. Using one again ends the old one. Ocean's Balm and Fresh Produce go on the
  creature that's healed.

### Armor impulses
Armor in Earth, Hardwood Armor and Metal Carapace:
- The impulse armor replaces your worn armor for 10 minutes. It keeps your runes and investment and counts as
  your best armor proficiency.
- You're offered the hardwood or rusty steel shield, scaled by level. It can Shield Block without the feat (needs
  Shield Block Reaction Prompter 1.2.3).
- The shield decays when broken or let go. A critical hit shatters Metal Carapace.
- When the effect ends (expires, or you delete it to Dismiss), your own armor comes back.

### Movement
- **Pushed automatically:** Roiling Mudslide pushes 5 feet (10 on a critical failure) and coats in mud until the
  end of the target's next turn. Steam Knight's steam pushes 5 feet. Tumbling Lumber pushes sideways out of the line.
- **Weight of Stone** lowers flying creatures 40 or 80 feet.
- **You pick where they go on the map:**
  - Flinging Updraft: willing creatures right away; unwilling ones after their save, half or full distance.
  - Volcanic Escape: your Leap.
  - The water junction: the creature you move.

### Areas and hazardous terrain (areas placed from the impulse's chat card)
- **Hazardous terrain** deals its damage for each square a creature moves into: Scorching Column, Rain of Razors,
  Hell of 1,000,000 Needles, and Ravel of Thorns inside your aura.
- **Rain of Rust:** metal creatures are Clumsy 1 while in the rain. At the start of their turn, their save is rolled
  and you roll the damage.
- **Impenetrable Fog:** creatures inside are concealed.
- **Tree of Duality:** enemies are dazzled (until their next turn after leaving), and allies are healed.
- **Infinite Expanse of Bluest Heaven:** a creature that enters rolls its save, and its effects end when it leaves.
- **Turn the Wheel of Seasons** advances at the start of each of your turns:
  - Spring: allies get 20 temporary HP.
  - Summer and Autumn: enemies' saves are rolled (Autumn also conceals everyone).
  - Winter: rolls its damage.

### More aura stances
- **Moving into your aura:** Thermal Nimbus and Crowned in Tempest's Fury deal their damage (once per turn), and
  Drifting Pollen asks for its save.
- **Winter Sleet:** a creature that moves more than a Step on the ice rolls its save or falls prone. A critical
  hit or critical failure from your water impulses slows creatures on the ice.
- **Ravel of Thorns:** a creature starting its turn in the thorns gets −10 feet to its Speeds until it leaves.
- **Steam Knight:** you're asked at the start of your turn whether to emit steam.
- **Ghosts in the Storm / Kindle Inner Flames:** affected creatures get their move-action benefits when they move.

### Stances the system leaves to the table
- **Magnetic Field:** when a metal creature (metal trait, or chain, composite or plate armor) moves the hard way in your
  aura (away from you on Attract, closer on Repel), a note says those squares are difficult terrain. The movement
  cost itself isn't changed.
- **Desert Wind:** attacks across the aura's edge (from outside at someone inside, or from inside at someone outside,
  except yours) roll the DC 5 flat check for concealment, and a failure makes the attack miss. Your air impulses get
  the stance's extra slashing damage set for one target or several, with no toggling.
- **Air Shroud:** a ranged weapon attack whose path passes through your aura takes −1, and the result is updated.
- **Drowning Mist:** the system has no effect for it, so using it puts on a stance effect (it ends with your aura). A
  creature that ends its turn in your aura holding its breath (it breathes air and has no swim Speed) attempts the
  Fortitude save once per round: Sickened 1 on a failure, Sickened 2 on a critical failure, immune for 24 hours on a
  critical success. Your aura is difficult terrain while the stance lasts. It's a region that moves with you, and swimming and flying aren't slowed.
- **Assume Earth's Mantle:** if you have Armor in Earth, you're asked whether to add its armor. It lasts as long as
  the Mantle and goes when the Mantle ends.
- **Orchard's Endurance** and **Geologic Attunement** are already complete in the system (resistance, rolling the
  persistent damage check twice, tremorsense).

### Rerolls and adjustments
- When an impulse save or an Elemental Blast attack is rerolled (a Hero Point, a fortune effect) or the GM adjusts it,
  what the old result applied (damage, conditions, effects, critical blast effects) is taken back and the new result is
  applied. An adjusted blast that now hits rolls its damage. A rerolled blast doesn't count as another use of the impulse
  (no second impulse junction or Lightning Rod). Forced movement isn't undone.
- The Hero Point and Adjust buttons come from General Automations.
- **PF2e Target Helper (Reyzor's module):** results in its save rows are used, NPC saves are written into them, and if
  it's set to roll saves itself, those creatures are left to it.

### Damage triggers and reactions
- **Shattershields:** the plates soak physical attacks, and a plate breaks when the damage exceeds its Hardness.
- **Spike Skin:** close melee attackers take the spikes' damage, and each physical hit takes a minute off.
- **Sea Glass Guardians:** after a critical hit or critical failure, if the creature is still above 0 HP, it's
  healed and the stance ends.
- **Reactions** (Deflecting Wave, Consume Power, Calcifying Sand, Volcanic Escape) are offered by PF2e Nuroch's
  Reaction Prompter when you take damage. What the reaction prevents is given back, and Calcifying Sand and Volcanic
  Escape post their card against the attacker so its save and damage are automated here.
- **Lightning Rod:** your next blast hit rolls the extra electricity damage (doubled on a critical hit) and
  skewers the target (−1 AC and saves against electricity, −2 for metal creatures).

### Still manual
These need choices or information the game doesn't have:
- your own Stride, Fly and Burrow movement (Burning Jet, Four Winds, the air junction)
- walls and structures (Wooden Palisade, Rock Rampart, Hedge Maze, Barrier of Boreal Frost, Jagged Berms)
- counteracting (Counter Element, Purify Element)
- Air Cushion and Body of Air's triggers
- touches for the metal junction

## Necromancer: thralls

Create Thrall works like a summon spell. (This moved here from PF2e Nuroch's Spell Automation 2.7.0. Thralls that the older version made still count.) When a necromancer casts it:

1. **Choose:** create 2 thralls, or 1 thrall and Command it right away, and pick Small or Medium. A Puppeteer also gets a box for one more thrall (Thrall Proliferation).
2. **Place:** click the map once for each thrall. A square more than 30 feet away, or an occupied one, is refused, and you pick again. Right-click or Escape stops.
3. **Created by the GM's client:** each caster gets one "Thrall (caster name)" actor in the "Summoned Creatures" folder. Its stats are refreshed every cast, and the caster's player owns it. The thrall follows the trait's rules:
   - level –1, 1 Hit Point, mindless and undead (not a minion, not summoned)
   - immune to bleed, death effects, disease, mental and poison
   - Speed 15 feet
   - its own saves, skill checks and Perception checks always fail
   - any check against it succeeds
   - its Strike uses the caster's spell attack modifier and deals 1d6, +1d6 at 5th level and every 4 levels after that
4. **Duration:** a "Thrall" effect lasts the spell's duration (1 minute). When it ends, the token is removed.
5. **Command:** with the 1-thrall choice, the caster's Command a Thrall action is posted to chat.

**Looks by Grim Fascination** (appearance only):
- Bone → skeleton (+5 feet of Speed)
- Flesh → zombie
- Blood → vampire spawn
- Spirit → ghost (its Strike can also deal spirit or void damage)

The art comes from the matching Monster Core creature, so a bestiary art module gives real tokens. Without one, a system icon is used.

**Other thrall spells:**
- **Bloody Tendrils:** up to 3, +1 per 3 ranks. They can't move, have 10-foot reach and are immune to physical damage.
- **Skeletal Lancers:** up to 5, Speed 30, reach 10, piercing damage.
- **Recurring Nightmare:** fly 60, void damage, can share a creature's space.

These spells' extra effects are left to the table.

**When a thrall is destroyed:**
- **What counts:** a thrall is destroyed when it drops to 0 HP (its token is removed), when its token is deleted (Consume Thrall, Necrotic Bomb, Dead Weight…), or when its duration runs out, because the trait says thralls are destroyed after 1 minute.
- **Blood:** the caster regains 1 HP (2 at 5th level, 3 at 9th, and so on).
- **Flesh:** the caster's player is asked whether to leave difficult terrain in the thrall's space. If no player is on, the GM is asked. The terrain disappears after 10 minutes of game time.

**A thrall's space:**
- **Difficult terrain:** each thrall carries a difficult-terrain region that moves with it (it's visible on the Regions layer). Flying isn't slowed.
- **Pushed aside:** a creature that ends its move on a thrall pushes it into an adjacent free square that isn't on the mover's path. Walls are respected. If no square is free, the GM gets a whispered note.
- **Flanking:** handled by the system already.
- **Escape:** uses the caster's spell attack through the thrall's unarmed Strike, also handled by the system.

**Grave spells that use a thrall** (Necrotic Bomb, Bone Spear, Deathly Scream, Bony Barrage, Zombie Horde, Dead Weight, Life Tap, Blood Infusion, Muscle Barrier, Song of the Soul, Bind Heroic Spirit, Temporary Possession, Calcification, Reanimate Foe…):
- **Pick the thrall first:** before the spell is cast, you pick the thrall. If only one is in range, it's used straight away. Otherwise, click the one you want. If you cancel, or none is in range, the spell isn't cast and no Focus Point is spent.
- **Area from the thrall:** with Nuroch's General Automations, the area comes from the thrall's space. Emanations sit on the thrall, cones and lines start from it, and Zombie Horde's burst must include its square. Then the thrall is destroyed.
- **Thrall Charge:** the thrall gets the Thrall Charge effect instead of being destroyed. If you chose to destroy it as part of the Strike, it goes after its damage roll. The effect lasts for that one Strike.
- **Sanguine Transference:** you and the thrall swap spaces.
- **Bony Barrage:** you're asked whether to destroy a second thrall for bone armor. If you say yes, a thrall inside the cone is destroyed. You and your allies in the cone take no damage and get the +1 AC effect.
- **Reach of the Dead and Beckoning Dirge:** after you use one, your next spell with a range is cast from a thrall within 60 feet. Its area starts there, and the thrall is destroyed.

**"Whenever you destroy a thrall"** (only when you destroy it, not when damage or the duration does):
- **Become as Spirit:** you get its resistance effect.
- **Reinforced Skeleton:** you get its +10-foot Speed effect.
- **Sanguine Mastery:** a creature adjacent to the thrall takes 1 bleed. If it's already bleeding, its bleed goes up by 1, once per round. If several are adjacent, you choose.
- **Thick Skin:** the first time each round, each enemy adjacent to you rolls a Fortitude save, and those who fail are sickened 1.

**Thralls you create:**
- **The Hallowed Dead / The Unholy Dead:** the thrall and its Strike get the holy or unholy trait, and the Strike deals 1 extra spirit damage (2 at 10th level).
- **Mobile Thralls:** you choose a climb or swim Speed (fly from 8th level) when you create thralls. Your choice is remembered for next time.
- **Inevitable Return** (offered by the Reaction Prompter): when a Small or Medium enemy dies within 30 feet, you're asked whether to use your reaction. If you do, a thrall of its size appears in its space. It's once per round, twice with Endless Return. With PF2e Nuroch's Reaction Prompter, it uses your reaction there; Endless Return's extra reaction is used first.
- **Instinctual Creation:** when you roll initiative, you're asked whether to place two thralls adjacent to you.
- **Instant Army:** place up to 20 thralls within 120 feet. Escape stops placing.
- **Bind Heroic Spirit:** a critical hit with a Strike while the effect is on asks whether to place a thrall adjacent to the target.
- **Amalgamate:** pick two adjacent thralls within 30 feet. They're replaced by a Large amalgamation with 10-foot reach, Speed 25 and its damage bonus.

**Focus Points:**
- **Consume Thrall:** destroy a thrall within 30 feet for +1 Focus Point. You're warned if you aren't at 0 Focus Points.
- **Refocus:** you're asked whether to destroy a thrall for 2 Focus Points instead of 1. Grave Focus refills the whole pool.
- **Reclaim Power:** destroy up to 3 thralls within 60 feet and regain HP equal to your level for each. With 3, you lower one of the listed conditions by 1, and Power Hungry refills your focus pool.

**Other feats and actions:**
- **Body Shield** (offered by the Reaction Prompter): an adjacent thrall is destroyed when the reaction's card is posted. The +2 AC and the resistance are the feat's own toggle.
- **Wings of Bone and Sinew:** a thrall within 30 feet is destroyed, and you gain a fly Speed of 30 feet for 1 minute (unlimited from 16th level).
- **Osteo Armaments:** at 8th level and up, you're asked whether to destroy an adjacent thrall for the decaying rune. The weapon itself is up to you.
- **Draining Strike:** on a hit, you pick thralls within 10 feet of you or the target to destroy. When the damage is rolled, you regain HP equal to the spirit damage. Turn on the feat's toggle for the extra dice, as usual.
- **Collateral Reinforcement:** all your thralls become immune to area and splash damage for 1 round.
- **March of the Dead:** move your thralls, then click Done. Each enemy adjacent to three or more of your thralls rolls a Fortitude save, and those who fail are encumbered and slowed 1 until the start of your next turn.

**Grave spells with lasting thralls:**
- **Skeletal Lancers:** an enemy that makes a Strike within 10 feet of a lancer takes 5 piercing damage, once per Strike.
- **Bloody Tendrils:** an enemy that ends its turn within a tendril's reach rolls a basic Reflex save against your spell DC, and takes the 1d12 bludgeoning damage (+1d12 per 3 ranks above 3rd) accordingly.

**Grave spells with areas:**
- **Zombie Horde:** General Automations places the burst, and it becomes difficult terrain. A creature that starts its turn in it rolls a basic Fortitude save against the bludgeoning damage. At the start of your turn, your thralls in the horde are destroyed, and the burst grows 5 feet for each (up to 30 feet).
- **Flesh Tsunami:** you aim the 60-foot cone from the thrall's space, and it becomes greater difficult terrain for 1 minute. If another of your thralls is in the cone, you're asked whether to destroy it. If you do, enemies in the cone roll Fortitude saves or are immobilized for 1 round.
- **Blossoming Gore:** you place the 20-foot burst on a corner of the thrall's space. A creature that enters it or starts its turn there takes the persistent bleed (+2 per rank above 5th). A bleeding creature that ends its turn there rolls a Fortitude save. On a success it's drained 1; on a failure, drained 1 and a thrall appears next to the field; on a critical failure, drained 2 and two thralls.
- **Blood Pool** (offered by the Reaction Prompter): when an enemy with blood dies within 30 feet, you're asked whether to use your reaction. If you do, a pool appears next to it for 1 minute. An ally who steps in is asked whether to absorb it, and regains HP equal to your level.

These areas need Nuroch's General Automations for aiming and are removed when their minute of game time is up.

**Next-spell feats:**
- **Vampiric Spell:** after you use it, your next spell's damage is measured. You gain temporary HP equal to half the most damage one creature took, for 1 minute.
- **Infuse Void:** if your next grave spell drops a creature to 0 HP, you regain 1 Focus Point, once per 10 minutes of game time. The extra void damage is the feat's own spellshape toggle.
- **Overburdening Spell:** your next spell's single target gets the Overburdening Spell effect.

**Focus Points:** Consume Thrall's Focus Point can only be spent on a grave spell. Another focus spell that would need it isn't cast, and you're told why.

**More grave spells:**
- **Life Tap:** once the save is in, you choose yourself or an ally within 30 feet of the thrall. They regain double the HP the creature lost to drained (level × drained value × 2), and each creature can be healed this way once per 10 minutes.
- **Recurring Nightmare:** when it appears in or moves into a creature's space, the creature rolls a Will save or is frightened 1 (frightened 2 on a critical failure).
- **Conglomerate of Limbs:** a Huge thrall with 40 HP (+10 per rank above 4th), Speed 25 and 10-foot reach.
- **Perfected Thrall:** 200 HP and Speed 40. An ability of yours that would destroy it takes 20 HP instead. On a critical hit, you place up to 4 thralls next to it or its target.
- **Living Graveyard:** a Gargantuan thrall with 400 HP, Speed 60 and 15-foot reach. Five thralls fall next to it, creatures within 10 feet roll Fortitude saves or fall prone, and each time it moves, up to 5 thralls appear along its path.

**More feats:**
- **Bone Burst** (offered by the Reaction Prompter): when an enemy next to one of your thralls moves away, makes a ranged attack or casts a manipulate spell, and you're within 30 feet of the thrall, you're asked whether to use your reaction. If you do, the thrall is destroyed, and the enemy rolls a basic Reflex save against 2d10 piercing damage (3d10 at 12th level, 4d10 at 18th).
- **Final Spite** (offered by the Reaction Prompter): when a creature drops you or a living ally within 30 feet to 0 HP, you're asked whether to use it, once per 10 minutes of game time. The creature saves against the persistent poison, one degree worse if it killed an NPC ally.
- **Poison Drinker** (offered by the Reaction Prompter): after a critical success on a Fortitude save against poison, you're asked whether to use it. You regain HP equal to the poison's level, or double the spell's rank.
- **Corrupted Ground and Hallowed Earth:** each puts a 1-minute effect on you. A holy creature or psychopomp (Corrupted Ground), or an unholy creature (Hallowed Earth), that ends its turn within 10 feet of you takes the damage.
- **Ectoplasmic Aura:** a 10-minute effect on you. You and allies within 30 feet get +1 AC, updated as tokens move and turns change. An enemy that ends its turn in the aura rolls a Fortitude save or can't use reactions until its next turn.
- **Conjurer of Corpses and Undead Familiar:** your summoned undead and your undead familiar can be picked wherever a thrall is picked. A familiar destroyed this way drops to 0 HP rather than vanishing.

**Not automated:**
- **Frequencies:** the system already tracks "once per day" and the like on the feats when you use them from the sheet.
- **Multiple attack penalty:** Draining Strike's two attacks and the thrall Strikes aren't counted; PF2e leaves the penalty to you.
- **Left to the table:** Dread Mosquito Storm's disease, Reanimate Foe, Bridge of Graves, Ocular Flesh, Temporary Possession's control, and Desperate Revival's draining. For Desperate Revival, Reaction Prompter keeps you at 1 HP, and the saves on the card can be rolled from the card.

**Limit:** the thrall's Strike and Escape count toward the caster's multiple attack penalty. PF2e doesn't track it, so pick the matching +0, −5 or −10 on the Strike.

Setting: **Necromancer: thralls** (on).

## Other classes (1.10.0)

These run through General Automations' rule engine, so each is listed in its rule editor (under "Built-in rules") and
can be turned off there.

- **Champion, Aura of Courage:** your frightened is 1 lower when you gain it, and allies within 15 feet lose 1 more at
  the end of your turn.
- **Champion, Devoted Guardian:** the ally gets the AC bonus.
- **Barbarian, Rage:** the temporary Hit Points (your level + Constitution modifier).
- **Bard, Martial Performance:** your Strike that deals damage extends your composition.
- **Investigator and others, Agonizing Rebuke:** a creature you Demoralize takes the mental damage at the start of its
  turns while it's frightened and within 30 feet of you, for up to 1 minute.
- **Monster Hunter and Known Weaknesses:** a critical success to Recall Knowledge against your prey gives you (and,
  with Known Weaknesses, your allies) +1 to the next attack against it.
- **Ranger, Shared Prey and Warden's Boon:** your Hunt Prey is shared with the ally you pick.
- **Swashbuckler:** Panache ends after a finisher.
- **Inventor, Invented Vulnerability:** the weakness, of the damage type you pick.
- **Blood magic users, Transfusion and Blood Shield:** spend sanguimancy Hit Points for fast healing or a blood shield.
- **Monk, Fuse Stance:** pick the two stances; both stances' effects are on at once.

### Sorcerer: blood magic

When a sorcerer casts a spell from their bloodline (one of its spells, or a focus spell), they're asked which blood
magic option they want: "Either you gain …, or a target takes …". The choice is applied to them or to the spell's
first target, with the numbers for the spell's rank (damage per rank, temporary Hit Points equal to the rank). Where
the bloodline says "you or one target", they're asked who. Setting: **Sorcerer: blood magic** (on).

Hag's Retributive Spite is shown, not applied (it waits for the next creature that damages you). An elemental
sorcerer's damage type is untyped unless the GM changes it.

## Settings
Each feature has its own world setting under **Configure Settings → PF2e Nuroch's Class Automation**.

## Publishing on GitHub

1. Put the contents of this folder at the top of the repository, with module.json at the root, not inside a subfolder. Include the `.github` folder.
2. Publish a release whose tag is the version, for example `v1.0.0`. The workflow in `.github/workflows/release.yml` fills in module.json's version, url, manifest and download, and attaches `module.json` and `module.zip` to the release.
3. In Foundry, install with this manifest URL: `https://github.com/<you>/<repository>/releases/latest/download/module.json`

## Interface

Everything this module shows follows [UI-GUIDELINES.md](UI-GUIDELINES.md), shared by all four of Nuroch's modules: readable text sizes, one look for lists of creatures, result tags, one button size, and players seeing only what their characters would know.
