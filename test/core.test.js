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
