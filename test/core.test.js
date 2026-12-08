// Unit tests for the pure parts of advancedRating.js. Run with: node --test test/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../advancedRating.js");

const S = core.DOMAINS.scene, P = core.DOMAINS.performer;
const tags = (...names) => ({ tags: names.map((name, i) => ({ id: String(i), name })) });

test("coerceBool follows the old Python rules", () => {
  assert.equal(core.coerceBool(true), true);
  assert.equal(core.coerceBool(" Yes "), true);
  assert.equal(core.coerceBool("off"), false);
  assert.equal(core.coerceBool(0), false);
  assert.equal(core.coerceBool(2), true);
  assert.equal(core.coerceBool(undefined, true), true);
  assert.equal(core.coerceBool(null), false);
});

test("coerceFloat parses numbers and strings, else the default", () => {
  assert.equal(core.coerceFloat("2.5"), 2.5);
  assert.equal(core.coerceFloat(3), 3);
  assert.equal(core.coerceFloat(""), 1.0);
  assert.equal(core.coerceFloat("abc", 0.5), 0.5);
  assert.equal(core.coerceFloat(undefined, 2), 2);
});

test("roundHalfEven matches Python 3 round()", () => {
  assert.equal(core.roundHalfEven(2.5), 2);
  assert.equal(core.roundHalfEven(3.5), 4);
  assert.equal(core.roundHalfEven(2.4999), 2);
  assert.equal(core.roundHalfEven(66.66666666666667), 67);
});

test("titleCase matches str.title() on ids", () => {
  assert.equal(core.titleCase("production_quality"), "Production_Quality");
  assert.equal(core.titleCase("abc1def"), "Abc1Def");
});

test("precision comes from the UI rating settings", () => {
  assert.equal(core.precisionFromUi({ ratingSystemOptions: { type: "stars", starPrecision: "tenth" } }), 1);
  assert.equal(core.precisionFromUi({ ratingSystemOptions: { type: "stars", starPrecision: "half" } }), 10);
  assert.equal(core.precisionFromUi({ ratingSystemOptions: { type: "decimal" } }), 1);
  assert.equal(core.precisionFromUi({}), 20);
});

test("unconfigured settings give the defaults, minus legacy disable flags", () => {
  const d = core.loadDomain({ scene_disable_chemistry: true }, "scene");
  assert.deepEqual(d.groups, S.groups);
  assert.equal(d.criteria.length, 5);
  assert.equal(d.criteria.find((c) => c.id === "chemistry").enabled, false);
  assert.equal(d.criteria.find((c) => c.id === "aesthetics").enabled, true);
});

test("configured criteria read names, groups, weights and switches", () => {
  const settings = {
    performer_group_ids: "physical, performance,extra",
    performer_group_weight_extra: "0.5",
    performer_criteria_ids: "face,new_one,ass",
    performer_name_new_one: "",
    performer_group_new_one: "nowhere",
    performer_weight_face: "2",
    performer_enabled_ass: "false",
  };
  const d = core.loadDomain(settings, "performer");
  assert.deepEqual(d.groups.map((g) => [g.id, g.name, g.weight]), [
    ["physical", "Physical", 1], ["performance", "Performance", 1], ["extra", "Extra", 0.5]]);
  assert.deepEqual(d.criteria, [
    { id: "face", name: "Face", group: "physical", weight: 2, enabled: true },
    { id: "new_one", name: "New_One", group: "physical", weight: 1, enabled: true },
    { id: "ass", name: "Ass", group: "physical", weight: 1, enabled: false },
  ]);
});

test("rating: weighted average within groups, then across groups", () => {
  const d = core.loadDomain({}, "performer");
  // physical: (5 + 3) / 2 = 4; performance: 2; overall (4 + 2) / 2 = 3 -> 60
  const r = core.calculateRating(tags("Face ★: 5", "Ass ★: 3", "Technique ★: 2", "Blonde"), d.criteria, d.groups, 1);
  assert.equal(r, 60);
});

test("rating: precision rounds half to even, then clamps to at least one step", () => {
  const d = core.loadDomain({}, "scene");
  // 2.5 / 5 -> 50 exact; precision 20: round(2.5) = 2 -> 40 (Python), not 60
  assert.equal(core.calculateRating(tags("Chemistry ★: 2", "Performance ★: 3"), d.criteria, d.groups, 20), 40);
  // a 0 score still gives the minimum step
  assert.equal(core.calculateRating(tags("Chemistry ★: 0"), d.criteria, d.groups, 10), 10);
});

test("rating: no matching tags, disabled criteria and unsuffixed names give no change", () => {
  const d = core.loadDomain({ scene_disable_chemistry: "1" }, "scene");
  assert.equal(core.calculateRating(tags("Blonde"), d.criteria, d.groups, 1), null);
  assert.equal(core.calculateRating(tags("Chemistry ★: 5"), d.criteria, d.groups, 1), null);
  assert.equal(core.calculateRating(tags("Performance: 5"), d.criteria, d.groups, 1), null);
  assert.equal(core.calculateRating({}, d.criteria, d.groups, 1), null);
});

test("rating: a group with weight 0 is left out", () => {
  const d = core.loadDomain({ performer_group_ids: "physical,performance", performer_group_weight_performance: 0 }, "performer");
  assert.equal(core.calculateRating(tags("Face ★: 5", "Technique ★: 1"), d.criteria, d.groups, 1), 100);
});

test("old plugin settings move under the scene_ and performer_ prefixes", () => {
  assert.deepEqual(core.rewriteKeys({ apr_criteria_ids: "a,b", disable_face: true, allow_destructive_actions: true }, "performer_"),
    { performer_criteria_ids: "a,b", performer_disable_face: true });
  assert.deepEqual(core.rewriteKeys(null, "scene_"), {});
});

test("tag names compare the loose stashapi way", () => {
  assert.equal(core.normalizeName("  Face ★:  4 "), core.normalizeName("face ★ 4"));
  assert.notEqual(core.normalizeName("Face ★: 4"), core.normalizeName("Face ★: 5"));
});

test("half-step tags count; anything past 5 or off the half grid does not", () => {
  const d = core.loadDomain({}, "scene");
  // 4.5 and 3.5 average to 4 -> 80/100 at full-star precision.
  assert.equal(core.calculateRating(tags("Chemistry ★: 4.5", "Performance ★: 3.5"), d.criteria, d.groups, 20), 80);
  assert.equal(core.calculateRating(tags("Chemistry ★: 0.5"), d.criteria, d.groups, 1), 10);
  for (const bad of ["Chemistry ★: 5.5", "Chemistry ★: 4.25", "Chemistry ★: 6", "Chemistry ★: 4."]) {
    assert.equal(core.calculateRating(tags(bad), d.criteria, d.groups, 1), null, bad);
  }
});

test("options: overall mode defaults to auto, unknown values fall back, half stars default off", () => {
  assert.deepEqual(core.loadOptions({}, "scene"), { mode: "auto", halfStars: false });
  assert.deepEqual(core.loadOptions({ performer_overall_mode: "Off", performer_half_stars: "true" }, "performer"), { mode: "off", halfStars: true });
  assert.equal(core.loadOptions({ scene_overall_mode: "manual" }, "scene").mode, "manual");
  assert.equal(core.loadOptions({ scene_overall_mode: "sometimes" }, "scene").mode, "auto");
  // One domain's setting does not leak into the other.
  assert.equal(core.loadOptions({ scene_overall_mode: "off" }, "performer").mode, "auto");
});

test("level tags: whole steps, or whole and half steps", () => {
  assert.deepEqual(core.levelNames(false), ["0", "1", "2", "3", "4", "5"]);
  assert.deepEqual(core.levelNames(true), ["0", "0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4", "4.5", "5"]);
  for (const lv of core.levelNames(true)) assert.match("Face ★: " + lv, core.TAG_PATTERN);
});

test("a save that names its fields and leaves tags alone is skipped", () => {
  assert.equal(core.touchesTags({ inputFields: ["id", "rating100"] }), false);
  assert.equal(core.touchesTags({ inputFields: ["id", "title", "tag_ids"] }), true);
  assert.equal(core.touchesTags({ inputFields: ["ids", "tag_ids"] }), true);
  // No field list (scan, identify): could be a tag change, so it runs.
  assert.equal(core.touchesTags({ inputFields: null }), true);
  assert.equal(core.touchesTags({ inputFields: [] }), true);
  assert.equal(core.touchesTags({}), true);
});
