// Advanced Rating backend (scene + performer), run by Stash's built-in JavaScript engine (Goja).
// Replaces advancedRating.py + lib/ + vendor/stashapi: hooks and tasks now run inside the Stash
// process instead of starting Python on every scene or performer save.
//
// Based on stashapp-plugin-advanced-scene-ratings by shackofnoreturn
// Original: https://github.com/shackofnoreturn/stashapp-plugin-advanced-scene-ratings
// License: AGPL v3 - https://www.gnu.org/licenses/agpl-3.0.html
//
// The same file is loaded by `node --test test/*.test.js` (it exports the pure functions when `module`
// exists); in Stash, `input` exists and the last line runs main(), whose value is the result.

"use strict";

var PLUGIN_ID = "advancedRating";

// "Face ★: 4" or, with half stars, "Face ★: 4.5". Half-step tags always count, whatever the setting.
var TAG_PATTERN = /^(.+?)\s*:\s*(5|[0-4](?:\.5)?)$/;
var TAG_SUFFIX = " ★";
var STAR_PRECISION_MAP = { FULL: 20, HALF: 10, QUARTER: 5, TENTH: 1 };
var MINIMUM_REQUIRED_TAGS = 1;

// What the plugin does to the overall Stash rating, per domain (<prefix>overall_mode):
//   auto   - set it whenever a criterion tag changes (the default, and the only behaviour before 3.3.0)
//   manual - leave it alone on save; only the Process/Recalculate tasks set it
//   off    - never touch it; the criteria are kept for their own sake
var OVERALL_MODES = ["auto", "manual", "off"];

var DOMAINS = {
  scene: {
    prefix: "scene_",
    tagParent: { name: "Advanced Rating System" },
    groups: [{ id: "overall", name: "Overall", weight: 1.0 }],
    criteria: [
      { id: "production_quality", name: "Production Quality", group: "overall", weight: 1.0, enabled: true, legacy_key: "disable_production_quality" },
      { id: "chemistry", name: "Chemistry", group: "overall", weight: 1.0, enabled: true, legacy_key: "disable_chemistry" },
      { id: "performance", name: "Performance", group: "overall", weight: 1.0, enabled: true, legacy_key: "disable_performance" },
      { id: "aesthetics", name: "Aesthetics", group: "overall", weight: 1.0, enabled: true, legacy_key: "disable_aesthetics" },
      { id: "creativity", name: "Creativity", group: "overall", weight: 1.0, enabled: true, legacy_key: "disable_creativity" },
    ],
  },
  performer: {
    prefix: "performer_",
    tagParent: { name: "Advanced Performer Rating" },
    groups: [
      { id: "physical", name: "Physical", weight: 1.0 },
      { id: "performance", name: "Performance", weight: 1.0 },
    ],
    criteria: [
      { id: "face", name: "Face", group: "physical", weight: 1.0, enabled: true, legacy_key: "disable_face" },
      { id: "breasts", name: "Breasts", group: "physical", weight: 1.0, enabled: true, legacy_key: "disable_breasts" },
      { id: "ass", name: "Ass", group: "physical", weight: 1.0, enabled: true, legacy_key: "disable_ass" },
      { id: "body", name: "Body Overall", group: "physical", weight: 1.0, enabled: true, legacy_key: "disable_body_overall" },
      { id: "genitals", name: "Genitals", group: "physical", weight: 1.0, enabled: true, legacy_key: "disable_genitals" },
      { id: "technique", name: "Technique", group: "performance", weight: 1.0, enabled: true, legacy_key: "disable_technique" },
      { id: "energy", name: "Energy & Presence", group: "performance", weight: 1.0, enabled: true, legacy_key: "disable_energy_presence" },
      { id: "sluttiness", name: "Sluttiness", group: "performance", weight: 1.0, enabled: true, legacy_key: "disable_sluttiness" },
    ],
  },
};

// Settings carried over from the two plugins this one replaced. The old ones used `apr_*` keys
// under their own ids; here they live under scene_* / performer_*.
var OLD_SCENE_ID = "advancedSceneRating";
var OLD_PERFORMER_ID = "advancedPerformerRating";
var LEGACY_PLUGIN_IDS = [OLD_SCENE_ID, OLD_PERFORMER_ID, "stashAppAdvancedRating"];
var MIGRATION_FLAG = "migration_done";
var SHARED_DESTRUCTIVE_KEY = "allow_destructive_actions";

// ---------- pure helpers (unit tested) ----------

function coerceBool(value, dflt) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return ["1", "true", "yes", "on"].indexOf(value.trim().toLowerCase()) >= 0;
  if (typeof value === "number") return value !== 0;
  return dflt === undefined ? false : dflt;
}

function coerceFloat(value, dflt) {
  if (dflt === undefined) dflt = 1.0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    var n = Number(value.trim());
    if (!isNaN(n)) return n;
  }
  return dflt;
}

// Python's str.title() for the ASCII ids it is used on ("production_quality" -> "Production_Quality").
function titleCase(s) {
  return String(s).replace(/[A-Za-z]+/g, function (w) {
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  });
}

// Python 3's round(): halves go to the even neighbour (round(2.5) == 2).
function roundHalfEven(x) {
  var f = Math.floor(x);
  var diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function findDefault(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}

function splitIds(raw) {
  return raw.split(",").map(function (s) { return s.trim(); }).filter(function (s) { return s; });
}

function copy(o) {
  return Object.assign({}, o);
}

function precisionFromUi(ui) {
  var rso = (ui && ui.ratingSystemOptions) || {};
  var type = String(rso.type || "").toUpperCase();
  var sp = String(rso.starPrecision || "").toUpperCase();
  if (type === "DECIMAL") return 1;
  return STAR_PRECISION_MAP.hasOwnProperty(sp) ? STAR_PRECISION_MAP[sp] : 20;
}

function loadGroups(settings, defaultGroups, prefix) {
  var raw = settings[prefix + "group_ids"];
  if (!raw || typeof raw !== "string") return defaultGroups.map(copy);
  var result = splitIds(raw).map(function (gid) {
    var d = findDefault(defaultGroups, gid);
    return {
      id: gid,
      name: settings[prefix + "group_name_" + gid] || (d ? d.name : titleCase(gid)),
      weight: coerceFloat(settings[prefix + "group_weight_" + gid], d ? d.weight : 1.0),
    };
  });
  return result.length ? result : defaultGroups.map(copy);
}

function loadCriteria(settings, defaultCriteria, groups, prefix) {
  var valid = {};
  groups.forEach(function (g) { valid[g.id] = true; });
  var fallback = groups.length ? groups[0].id : (defaultCriteria.length ? defaultCriteria[0].group : "overall");

  var raw = settings[prefix + "criteria_ids"];
  if (!raw || typeof raw !== "string") {
    // Not configured in the new form: the defaults, minus any switched off by a legacy disable_X flag.
    return defaultCriteria.map(function (d) {
      var off = coerceBool(d.legacy_key ? settings[prefix + d.legacy_key] : undefined, false);
      return { id: d.id, name: d.name, group: valid[d.group] ? d.group : fallback, weight: d.weight, enabled: d.enabled && !off };
    });
  }
  return splitIds(raw).map(function (cid) {
    var d = findDefault(defaultCriteria, cid);
    var group = settings[prefix + "group_" + cid] || (d ? d.group : fallback);
    if (!valid[group]) group = fallback;
    return {
      id: cid,
      name: settings[prefix + "name_" + cid] || (d ? d.name : titleCase(cid)),
      group: group,
      weight: coerceFloat(settings[prefix + "weight_" + cid], d ? d.weight : 1.0),
      enabled: coerceBool(settings[prefix + "enabled_" + cid], d ? d.enabled : true),
    };
  });
}

function loadDomain(settings, domain) {
  var d = DOMAINS[domain];
  var groups = loadGroups(settings, d.groups, d.prefix);
  return { groups: groups, criteria: loadCriteria(settings, d.criteria, groups, d.prefix) };
}

function loadOptions(settings, domain) {
  var prefix = DOMAINS[domain].prefix;
  var mode = String(settings[prefix + "overall_mode"] || "").trim().toLowerCase();
  return {
    mode: OVERALL_MODES.indexOf(mode) >= 0 ? mode : "auto",
    halfStars: coerceBool(settings[prefix + "half_stars"], false),
  };
}

// Level tag suffixes: "0".."5", plus "0.5".."4.5" with half stars.
function levelNames(half) {
  var out = [];
  for (var i = 0; i <= 5; i++) {
    out.push(String(i));
    if (half && i < 5) out.push(i + ".5");
  }
  return out;
}

// False only when Stash says which fields the save changed and tag_ids is not one of them: then the
// criteria cannot have changed, and a rating the user set by hand stays. Saves that do not say
// (scans, identify) are treated as possible tag changes.
function touchesTags(hook) {
  var f = hook && (hook.inputFields || hook.InputFields);
  if (!f || typeof f.length !== "number" || f.length === 0) return true;
  for (var i = 0; i < f.length; i++) if (String(f[i]) === "tag_ids") return true;
  return false;
}

function tagPrefix(criterion) {
  return criterion.name + TAG_SUFFIX;
}

function sum(list, fn) {
  var t = 0;
  for (var i = 0; i < list.length; i++) t += fn(list[i]);
  return t;
}

// The new rating100 from an entity's "<Criterion> ★: N" tags, or null when it should not change.
function calculateRating(entity, criteria, groups, precision) {
  var enabled = criteria.filter(function (c) { return c.enabled; });
  if (!enabled.length) return null;
  var byPrefix = {};
  enabled.forEach(function (c) { byPrefix[tagPrefix(c)] = c; });

  var hits = {};
  groups.forEach(function (g) { hits[g.id] = []; });
  (entity.tags || []).forEach(function (t) {
    var m = TAG_PATTERN.exec(t.name);
    if (!m) return;
    var c = byPrefix.hasOwnProperty(m[1].trim()) ? byPrefix[m[1].trim()] : null;
    if (!c || !hits.hasOwnProperty(c.group)) return;
    hits[c.group].push([parseFloat(m[2]), Number(c.weight)]);
  });

  var total = 0;
  Object.keys(hits).forEach(function (k) { total += hits[k].length; });
  if (total < MINIMUM_REQUIRED_TAGS) return null;

  var contributions = [];
  groups.forEach(function (g) {
    var h = hits[g.id] || [];
    var tw = sum(h, function (x) { return x[1]; });
    if (tw <= 0) return;
    var gavg = sum(h, function (x) { return x[0] * x[1]; }) / tw;
    var gw = Number(g.weight === undefined ? 1.0 : g.weight);
    if (gw <= 0) return;
    contributions.push([gavg, gw]);
  });
  if (!contributions.length) return null;
  var finalAvg = sum(contributions, function (x) { return x[0] * x[1]; }) / sum(contributions, function (x) { return x[1]; });

  precision = Math.max(1, precision);
  var r = roundHalfEven(finalAvg * 20 / precision) * precision;
  return Math.max(precision, Math.min(100, r));
}

// Old plugin keys under the merged plugin's prefix: apr_X -> <prefix>X, anything else -> <prefix><key>.
function rewriteKeys(src, prefix) {
  var out = {};
  if (!src || typeof src !== "object") return out;
  Object.keys(src).forEach(function (key) {
    if (key === SHARED_DESTRUCTIVE_KEY) return;
    out[key.indexOf("apr_") === 0 ? prefix + key.slice(4) : prefix + key] = src[key];
  });
  return out;
}

// The same loose match stashapi used to find a tag by name: punctuation and runs of whitespace
// become one space, ends trimmed, case ignored.
function normalizeName(s) {
  return String(s)
    .replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, " ")
    .replace(/[ \t\n\r\x0b\x0c]+/g, " ")
    .replace(/^[ \t\n\r\x0b\x0c]+|[ \t\n\r\x0b\x0c]+$/g, "")
    .toLowerCase();
}

// ---------- Stash calls ----------

function logAt(level, msg) {
  if (typeof log !== "undefined" && log[level]) log[level](msg);
}

function q(query, variables) {
  return gql.Do(query, variables || {});
}

var CONFIG_QUERY = "query($ids: [ID!]) { configuration { ui plugins(include: $ids) } }";
var CONFIGURE_PLUGIN = "mutation($id: ID!, $input: Map!) { configurePlugin(plugin_id: $id, input: $input) }";

function readConfig() {
  var c = q(CONFIG_QUERY, { ids: [PLUGIN_ID].concat(LEGACY_PLUGIN_IDS) }).configuration;
  return { ui: c.ui || {}, plugins: c.plugins || {} };
}

// configurePlugin replaces the whole block, so merge the new values into what is there.
function configureMerged(pluginId, current, values) {
  q(CONFIGURE_PLUGIN, { id: pluginId, input: Object.assign({}, current || {}, values) });
}

function clearLegacyBlocks(plugins) {
  LEGACY_PLUGIN_IDS.forEach(function (pid) {
    var block = plugins[pid];
    if (!block || !Object.keys(block).length) return;
    try {
      q(CONFIGURE_PLUGIN, { id: pid, input: {} });
      logAt("Info", "MIGRATE: Cleared leftover '" + pid + "' config block.");
    } catch (e) {
      logAt("Error", "MIGRATE: Failed to clear '" + pid + "' config: " + e);
    }
  });
}

// Idempotent. True when it wrote this plugin's settings (so they need reading again).
function migrate(cfg, force) {
  var plugins = cfg.plugins;
  var own = plugins[PLUGIN_ID] || {};
  if (!force && own[MIGRATION_FLAG]) {
    clearLegacyBlocks(plugins);
    return false;
  }
  var oldScene = plugins[OLD_SCENE_ID] || {};
  var oldPerformer = plugins[OLD_PERFORMER_ID] || {};
  var values = {};
  if (!Object.keys(oldScene).length && !Object.keys(oldPerformer).length && !force) {
    values[MIGRATION_FLAG] = true;
    try {
      configureMerged(PLUGIN_ID, own, values);
      logAt("Info", "MIGRATE: No legacy plugin configs found; marked migration_done.");
    } catch (e) {
      logAt("Error", "MIGRATE: Failed to set migration flag: " + e);
    }
    clearLegacyBlocks(plugins);
    return true;
  }
  var sceneKeys = rewriteKeys(oldScene, "scene_");
  var performerKeys = rewriteKeys(oldPerformer, "performer_");
  Object.assign(values, sceneKeys, performerKeys);
  if (coerceBool(oldScene[SHARED_DESTRUCTIVE_KEY], false) || coerceBool(oldPerformer[SHARED_DESTRUCTIVE_KEY], false)) {
    values[SHARED_DESTRUCTIVE_KEY] = true;
  }
  values[MIGRATION_FLAG] = true;
  try {
    configureMerged(PLUGIN_ID, own, values);
    logAt("Info", "MIGRATE: Imported " + Object.keys(sceneKeys).length + " scene keys + " +
      Object.keys(performerKeys).length + " performer keys from legacy plugins.");
    clearLegacyBlocks(plugins);
    return true;
  } catch (e) {
    logAt("Error", "MIGRATE: Failed to write merged config: " + e);
    return false;
  }
}

var ENTITY = {
  scene: {
    find: "query($id: ID!) { findScene(id: $id) { id title rating100 tags { id name } } }",
    findField: "findScene",
    list: "query($p: Int!) { findScenes(filter: { page: $p, per_page: 1000, sort: \"id\", direction: ASC }) { count scenes { id title rating100 tags { id name } } } }",
    listField: "findScenes",
    itemsField: "scenes",
    update: "mutation($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }",
    label: function (e) { return "Scene " + (e.title || e.id); },
  },
  performer: {
    find: "query($id: ID!) { findPerformer(id: $id) { id name rating100 tags { id name } } }",
    findField: "findPerformer",
    list: "query($p: Int!) { findPerformers(filter: { page: $p, per_page: 1000, sort: \"id\", direction: ASC }) { count performers { id name rating100 tags { id name } } } }",
    listField: "findPerformers",
    itemsField: "performers",
    update: "mutation($input: PerformerUpdateInput!) { performerUpdate(input: $input) { id } }",
    label: function (e) { return "Performer " + (e.name || e.id); },
  },
};

// Writes the new rating when it differs. True when it wrote.
function applyRating(domain, entity, dom, precision, verbose) {
  var next = calculateRating(entity, dom.criteria, dom.groups, precision);
  if (next === null) return false;
  if ((entity.rating100 || 0) === next) return false;
  q(ENTITY[domain].update, { input: { id: entity.id, rating100: next } });
  if (verbose) logAt("Info", "Updating " + ENTITY[domain].label(entity) + " rating to " + next + "/100");
  return true;
}

function handleHook(domain, hook, settings, precision) {
  if (loadOptions(settings, domain).mode !== "auto") return;
  var id = hook.id || hook.ID || (hook.input && hook.input.id);
  if (!id) {
    logAt("Error", "HANDLE HOOKS: Missing " + domain + " ID in hook context.");
    return;
  }
  var entity = q(ENTITY[domain].find, { id: String(id) })[ENTITY[domain].findField];
  if (!entity) {
    logAt("Error", "HANDLE HOOKS: " + domain + " " + id + " not found.");
    return;
  }
  try {
    applyRating(domain, entity, loadDomain(settings, domain), precision, true);
  } catch (e) {
    logAt("Error", "CALCULATE RATING: Failed to update " + domain + " " + entity.id + ": " + e);
  }
}

function processAll(domain, settings, precision) {
  var E = ENTITY[domain], noun = E.itemsField.toUpperCase();
  if (loadOptions(settings, domain).mode === "off") {
    logAt("Info", "PROCESS " + noun + ": Overall rating updates are turned off for " + E.itemsField + " in the plugin settings; nothing changed.");
    return;
  }
  logAt("Info", "PROCESSING ALL " + noun);
  var dom = loadDomain(settings, domain);
  var page = 1, seen = 0, changed = 0, total = 0;
  for (;;) {
    var res;
    try {
      res = q(E.list, { p: page })[E.listField];
    } catch (e) {
      logAt("Error", "PROCESS " + noun + ": Failed to fetch page " + page + ": " + e);
      return;
    }
    total = res.count;
    var items = res[E.itemsField] || [];
    if (!items.length) break;
    items.forEach(function (it) {
      try {
        if (applyRating(domain, it, dom, precision, false)) changed++;
      } catch (e) {
        logAt("Error", "PROCESS " + noun + ": Failed on " + domain + " " + it.id + ": " + e);
      }
    });
    seen += items.length;
    if (typeof log !== "undefined" && log.Progress && total) log.Progress(seen / total);
    page++;
  }
  logAt("Info", "PROCESS " + noun + ": Done (" + seen + " processed, " + changed + " changed)");
}

var FIND_TAGS = "query($q: String!) { findTags(filter: { q: $q, per_page: -1 }) { tags { id name aliases } } }";

function findTag(name) {
  var want = normalizeName(name);
  var tags = q(FIND_TAGS, { q: name }).findTags.tags || [];
  for (var i = 0; i < tags.length; i++) {
    var t = tags[i];
    if (normalizeName(t.name) === want) return t;
    for (var j = 0; j < (t.aliases || []).length; j++) if (normalizeName(t.aliases[j]) === want) return t;
  }
  return null;
}

function findOrCreateTag(name, parentId) {
  try {
    var tag = findTag(name);
    if (tag) return tag;
    var input = { name: name, ignore_auto_tag: true };
    if (parentId) input.parent_ids = [parentId];
    return q("mutation($input: TagCreateInput!) { tagCreate(input: $input) { id name } }", { input: input }).tagCreate;
  } catch (e) {
    logAt("Error", "FIND TAG: Error finding or creating '" + name + "': " + e);
    return null;
  }
}

function createTags(domain, settings) {
  logAt("Info", "CREATING TAGS ...");
  var root = findOrCreateTag(DOMAINS[domain].tagParent.name, null);
  if (!root) {
    logAt("Error", "CREATE TAGS: Failed to create or retrieve root tag.");
    return;
  }
  var levels = levelNames(loadOptions(settings, domain).halfStars);
  loadDomain(settings, domain).criteria.filter(function (c) { return c.enabled; }).forEach(function (c) {
    var prefix = tagPrefix(c);
    var cat = findOrCreateTag(prefix, root.id);
    if (!cat) {
      logAt("Error", "CREATE TAGS: Failed to create '" + prefix + "', skipping.");
      return;
    }
    levels.forEach(function (lv) {
      if (!findOrCreateTag(prefix + ": " + lv, cat.id)) logAt("Error", "CREATE TAGS: Failed to create subtag '" + prefix + ": " + lv + "'");
    });
  });
}

function removeTags(domain, settings) {
  logAt("Info", "REMOVING TAGS ...");
  if (!coerceBool(settings[SHARED_DESTRUCTIVE_KEY], false)) {
    logAt("Warn", "REMOVE TAGS: Destructive actions disabled.");
    return;
  }
  function remove(name) {
    try {
      var tag = findTag(name);
      if (tag) q("mutation($input: TagDestroyInput!) { tagDestroy(input: $input) }", { input: { id: tag.id } });
    } catch (e) {
      logAt("Error", "REMOVE TAG: Failed to remove '" + name + "': " + e);
    }
  }
  loadDomain(settings, domain).criteria.forEach(function (c) {
    var prefix = tagPrefix(c);
    levelNames(true).forEach(function (lv) { remove(prefix + ": " + lv); });
    remove(prefix);
  });
  remove(DOMAINS[domain].tagParent.name);
}

var HOOK_DOMAIN = { "Scene.Update.Post": "scene", "Performer.Update.Post": "performer" };

function main() {
  var args = (input && (input.Args || input.args)) || {};
  var hook = args.hookContext;
  // Most saves from other plugins and tasks never touch tags: leave before the first query.
  if (hook && !touchesTags(hook)) return { Output: "skipped" };
  try {
    var cfg = readConfig();
    var mode = args.mode;
    if (migrate(cfg, mode === "migrate")) cfg = readConfig();
    var settings = cfg.plugins[PLUGIN_ID] || {};
    var precision = precisionFromUi(cfg.ui);

    if (hook) {
      var domain = HOOK_DOMAIN[hook.type || hook.Type];
      if (domain) handleHook(domain, hook, settings, precision);
      return { Output: "ok" };
    }
    if (mode === "process_scenes") processAll("scene", settings, precision);
    else if (mode === "process_performers") processAll("performer", settings, precision);
    else if (mode === "create_scene_tags") createTags("scene", settings);
    else if (mode === "create_performer_tags") createTags("performer", settings);
    else if (mode === "remove_scene_tags") removeTags("scene", settings);
    else if (mode === "remove_performer_tags") removeTags("performer", settings);
    return { Output: "ok" };
  } catch (e) {
    logAt("Error", "ADVANCED RATING: " + e);
    return { Error: String(e) };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    coerceBool: coerceBool, coerceFloat: coerceFloat, titleCase: titleCase, roundHalfEven: roundHalfEven,
    precisionFromUi: precisionFromUi, loadGroups: loadGroups, loadCriteria: loadCriteria, loadDomain: loadDomain,
    calculateRating: calculateRating, rewriteKeys: rewriteKeys, normalizeName: normalizeName, DOMAINS: DOMAINS,
    loadOptions: loadOptions, levelNames: levelNames, touchesTags: touchesTags, TAG_PATTERN: TAG_PATTERN,
  };
}

typeof input !== "undefined" ? main() : undefined;
