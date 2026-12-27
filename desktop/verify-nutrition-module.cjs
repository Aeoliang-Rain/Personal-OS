const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const nutrition = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
const { assertNutritionWrite } = require('../modules/nutrition/main.cjs');
const profile = {age:'30',height:'170',weight:'65',sex:'female',activity:'1.375',goal:'maintain',eligible:true};
test('body estimates retain the original formula, explicit eligibility and editable base goals', () => {
  const { targets, basis } = nutrition.estimateBodyTargets(profile);
  assert.equal(targets.calories, Math.round((650+6.25*170-150-161)*1.375));
  assert.match(basis,/20%/);
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,eligible:false}));
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,weight:'44',goal:'lose'}));
});
test('meal estimates, deduplication and optional training summary keep goals independent', () => {
  const base = nutrition.defaultNutritionGoals;
  const amount = nutrition.estimateFromFoodReference('米饭150g');
  const meal = { ...amount, date:'2026-12-02', id:'m' };
  const day = nutrition.nutritionForDay(meal.date, base, [meal,meal], profile);
  assert.equal(day.mealCount,1); assert.equal(day.consumed.calories,amount.calories);
  assert.equal(day.nutrition.targets.calories,base.calories);
  const active = nutrition.nutritionForDay(meal.date,base,[],profile,{qualifyingHighIntensity:true,dynamicNutrition:true,completed:0,hasPlan:true,minutesUntilPlan:45});
  assert.equal(active.nutrition.suggestedTargets.calories, base.calories+100);
  assert.equal(active.nutrition.targets.calories,base.calories); assert.match(active.mealAdvice,/训练前/);
});
test('parseNutritionEstimate extracts valid JSON despite prose braces and rejects malformed JSON cleanly', () => {
  assert.deepEqual(
    { ...nutrition.parseNutritionEstimate('说明：{估算}\n{"calories":500,"protein":20,"carbs":60,"fat":15}') },
    { calories: 500, protein: 20, carbs: 60, fat: 15 },
  );
  assert.deepEqual(
    { ...nutrition.parseNutritionEstimate('说明：{估算}\n{"note":"含{括号}与\\"引号\\"","calories":"420","protein":"18.4","carbs":" 52.5 ","fat":0}') },
    { calories: 420, protein: 18.4, carbs: 52.5, fat: 0 },
  );
  assert.deepEqual(
    { ...nutrition.parseNutritionEstimate('估算如下：\n```json\n{"calories":320,"protein":12.5,"carbs":40,"fat":8}\n```\n备注：{参考}') },
    { calories: 320, protein: 12.5, carbs: 40, fat: 8 },
  );
  assert.deepEqual(
    { ...nutrition.parseNutritionEstimate('说明：{未闭合\n{"calories":500,"protein":20,"carbs":60,"fat":15}') },
    { calories: 500, protein: 20, carbs: 60, fat: 15 },
  );

  for (const malformed of [
    '{bad json}',
    '说明：{估算} 暂无结果',
    '{"calories":500,"protein":20,',
    '[]',
    'null',
    '123',
  ]) {
    assert.throws(
      () => nutrition.parseNutritionEstimate(malformed),
      (err) => err instanceof Error && err.name === 'Error' && !(err instanceof SyntaxError) && err.message === 'AI 没有返回可读取的营养数据',
      `expected friendly parse error for ${malformed}`,
    );
  }
});
test('parseNutritionEstimate strictly rejects non-numeric types, whitespace strings, and invalid numbers', () => {
  for (const invalid of [
    '{"calories":false,"protein":20,"carbs":60,"fat":15}',
    '{"calories":500,"protein":true,"carbs":60,"fat":15}',
    '{"calories":500,"protein":20,"carbs":[],"fat":15}',
    '{"calories":500,"protein":20,"carbs":60,"fat":[15]}',
    '{"calories":"   ","protein":20,"carbs":60,"fat":15}',
    '{"calories":500,"protein":20,"carbs":60,"fat":{}}',
    '{"calories":500,"protein":20,"carbs":60,"fat":{"calories":1,"protein":2,"carbs":3,"fat":4}}',
    '{"calories":null,"protein":20,"carbs":60,"fat":15}',
    '{"protein":20,"carbs":60,"fat":15}',
    '{"calories":-10,"protein":20,"carbs":60,"fat":15}',
    '{"calories":"Infinity","protein":20,"carbs":60,"fat":15}',
    '{"calories":"NaN","protein":20,"carbs":60,"fat":15}',
  ]) {
    assert.throws(
      () => nutrition.parseNutritionEstimate(invalid),
      (err) => err instanceof Error && err.name === 'Error' && err.message === 'AI 返回的营养数据不完整',
      `expected incomplete nutrition error for ${invalid}`,
    );
  }
});
test('assertNutritionWrite enforces strict UTC calendar dates while allowing leap-year dates and legacy records', () => {
  const validMeal = { id: 'm-leap', date: '2024-02-29', meal: '午餐', foods: '米饭', calories: 400, protein: 20, carbs: 60, fat: 8 };
  const legacyMeal = { id: 'legacy-meal', calories: 350 };
  assert.doesNotThrow(() => assertNutritionWrite({ meals: [legacyMeal, validMeal] }, { meals: [legacyMeal] }));
  for (const badDate of ['0000-01-01', '2026-00-10', '2026-13-01', '2026-01-00', '2026-01-32', '2026-02-29', '2026-02-31', '2026-04-31', '2026-99-99']) {
    assert.throws(() => assertNutritionWrite({ meals: [{ ...validMeal, id: `m-${badDate}`, date: badDate }] }, {}), /请核对餐次、日期和营养数据/);
  }
});
