# Advanced Rating

Rate Stash scenes **and** performers across configurable criteria. The overall Stash rating (`rating100`) is calculated as a weighted average of per-criterion tag scores, grouped into weight-balanced buckets.

This plugin supersedes two predecessor plugins:

- [stash-advanced-scene-rating](https://github.com/ordureconnoisseur/stash-advanced-scene-rating) (archived)
- `stash-advanced-performer-rating` — renamed to this repo, so its old URL redirects here

Existing settings from either predecessor are imported automatically the first time the plugin runs (see [Migration](#migration) below). Existing rating tags continue to work unchanged.

Since 3.2.0 the plugin runs inside Stash's own JavaScript engine, so it needs no Python or pip packages, and saving a scene or performer no longer starts a separate program.

## Install

### Option 1 — Automatic (recommended)

1. In Stash go to **Settings → Plugins → Available Plugins → Add Source** and enter:
   ```
   https://ordureconnoisseur.github.io/plugins/main/index.yml
   ```
2. Find **Advanced Rating** in the plugin browser and click **Install**.
3. Open **Settings → Plugins → Advanced Rating** to configure groups/criteria and to trigger automatic migration from the old plugins.

### Option 2 — Manual

1. Download this repository (Code → Download ZIP) and extract it.
2. Place the extracted folder into your Stash plugins directory (e.g. `~/.stash/plugins/advancedRating/`).
3. In Stash: **Settings → Plugins → Reload Plugins**.
4. Open **Settings → Plugins → Advanced Rating** to configure groups/criteria and to trigger automatic migration from the old plugins.

## How it works

Each criterion has a Stash tag named `<Criterion Name> ★`, with child tags `<Criterion Name> ★: 0` through `<Criterion Name> ★: 5`. Tagging a scene or performer with `<Criterion> ★: 3` records a score of 3/5 for that criterion. With half stars on, there are also `★: 0.5` through `★: 4.5`. The plugin's `Scene.Update.Post` / `Performer.Update.Post` hooks recompute the entity's overall rating as a weighted mean, mapped to Stash's `rating100` according to your configured star precision.

The hooks only do work when a save changes the entity's tags. Saves that change other fields (a title, a manual click on Stash's own rating stars, another plugin's edits) are left alone, so a rating you set by hand stays until a criterion changes.

## Configuration

The settings panel (Settings → Plugins → Advanced Rating) is split into:

- **General** — rating precision (read from Stash's own Rating System setting) and a destructive-actions toggle (gates "Remove orphaned tags" and "Delete all rating tags").
- **Scenes** — two options, then groups, criteria, weights, descriptions, plus per-domain actions (Save, Recalculate all scenes, Reset to defaults, Remove orphaned tags, Delete all rating tags). The options:
  - **Overall rating**: *Every time a criterion changes* (the default), *Only when I recalculate* (pauses the hook, for example while other plugin tasks run; Recalculate catches up), or *Never* (keep rating the criteria, set the overall rating yourself).
  - **Half stars**: click the left half of a star to give a criterion half a star. Save creates the half-step tags. Half-step tags count towards the rating whether this is on or not.
- **Performers** — same controls, scoped to performer rating tags.

Each domain stores config under its own key namespace (`scene_*` and `performer_*`) inside the single `advancedRating` plugin config, so the two domains stay independent.

## Migration

When the plugin first runs (either via a hook firing or via opening the settings panel), it imports settings from the two predecessor plugins:

| Source plugin                  | Migrates to                       |
|--------------------------------|-----------------------------------|
| `advancedSceneRating`          | `scene_*` keys under `advancedRating` |
| `advancedPerformerRating`      | `performer_*` keys under `advancedRating` |

The `allow_destructive_actions` flag is OR-ed from both old configs into a single shared flag. After migration, a `migration_done: true` flag is written so the import only happens once.

You can re-run the migration manually via the **Migrate Settings From Old Plugins** plugin task.

After migration:

- Existing rating tags continue to work unchanged — tag names (`Production Quality ★`, `Face ★`, etc.) are not renamed.
- The old plugins can be uninstalled at your convenience; their settings remain in Stash's config (unused) until you remove them manually.

## Hooks & tasks

| Hook trigger          | What runs                                       |
|-----------------------|-------------------------------------------------|
| `Scene.Update.Post`   | Recalculates that scene's `rating100` when its tags changed and Overall rating is set to *Every time a criterion changes* |
| `Performer.Update.Post` | The same for performers                        |

Tasks available from **Settings → Tasks → Plugin Tasks**:

- **Process All Scenes** / **Process All Performers** — bulk recalculate (does nothing when Overall rating is set to *Never*)
- **Create Scene Rating Tags** / **Create Performer Rating Tags** — pre-create the tag hierarchy
- **Remove Scene Rating Tags** / **Remove Performer Rating Tags** — destructive cleanup (requires `allow_destructive_actions`)
- **Migrate Settings From Old Plugins** — re-run the one-shot import

## Support

Free, and staying that way. If it has earned a place in your setup and you feel like
chipping in, there is [GitHub Sponsors](https://github.com/sponsors/ordureconnoisseur)
and [Ko-fi](https://ko-fi.com/ordureconnoisseur).

Current goal: an Apple Developer Program membership (99 USD/year). That is the one
thing standing between the iOS ports of binge and multiview and a build that lasts
longer than seven days on someone else's phone.

## Credits

Based on [stashapp-plugin-advanced-scene-ratings](https://github.com/shackofnoreturn/stashapp-plugin-advanced-scene-ratings) by **shackofnoreturn**. Licensed under AGPL v3.
