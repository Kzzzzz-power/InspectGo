import test from 'node:test';
import assert from 'node:assert/strict';
import {initPhotoDescription, photoJobMessage} from '../frontend/photo-description.js';

test('photo summary never labels queued or interrupted jobs as saved', () => {
  for (const status of ['queued','running']) assert.match(photoJobMessage({status}), /正在生成/);
  assert.match(photoJobMessage({status:'interrupted'}), /尚未取得保存确认/);
});
test('only successful evidence gets a saved summary with explicit human review boundary', () => {
  assert.match(photoJobMessage({status:'completed',evidence:{status:'ok'}}), /不代表现场覆盖或复核通过/);
  assert.equal(photoJobMessage({status:'completed',evidence:{status:'unavailable',error:'视觉模型未配置'}}), '视觉模型未配置');
  assert.match(photoJobMessage({status:'completed',evidence:{status:'error'}}), /没有生成替代结论/);
});


function openPhotoWithPolling(t, responses) {
  const nodes = new Map();
  const timers = new Map();
  const makeNode = () => Object.assign(new EventTarget(), {
    append() {}, replaceChildren() {}, setAttribute() {}, remove() {},
    classList: {add() {}},
  });
  const dialog = Object.assign(makeNode(), {open: true});
  const document = Object.assign(new EventTarget(), {hidden: false, getElementById: () => dialog});
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const id = Symbol();
    timers.set(id, {callback, delay});
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  const saved = new Map();
  for (const [key, value] of Object.entries({document, window: new EventTarget()})) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {configurable: true, value});
  }
  const ui = initPhotoDescription({
    el(tag, attrs = {}) {
      const node = makeNode();
      if (attrs.id) nodes.set(attrs.id, node);
      return node;
    },
    button: makeNode,
    async api(url) {
      if (url.endsWith('/config')) return {enabled:true, configured:true};
      if (url.endsWith('/descriptions')) return {items:[{status:'running', description_id:'job-1'}]};
      assert.equal(url, '/api/photo-descriptions/job-1');
      assert.ok(responses.length, 'unexpected extra poll');
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
    postJSON: () => assert.fail('polling must never submit a new description'),
  });
  t.after(() => {
    ui.destroy();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  ui.setPhoto({image_id:'photo-1'});
  return {nodes, timers, async tick() {
    assert.equal(timers.size, 1, 'one poll should be scheduled');
    const [[id, timer]] = timers;
    timers.delete(id);
    await timer.callback();
    return timer.delay;
  }};
}

test('photo polling recovers from transient errors and shows the completed description', async t => {
  const ui = openPhotoWithPolling(t, [
    new TypeError('网络连接暂时中断'),
    Object.assign(new Error('服务暂不可用'), {status:503}),
    {status:'running', description_id:'job-1'},
    {status:'completed', evidence:{status:'ok', value_json:{description:'空调面板'}}},
  ]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(await ui.tick(), 1200);
  assert.match(ui.nodes.get('photo-ai-status').textContent, /网络连接暂时中断/);
  assert.equal(await ui.tick(), 2400);
  assert.equal(await ui.tick(), 4800);
  assert.equal(await ui.tick(), 1200);
  assert.match(ui.nodes.get('photo-ai-status').textContent, /辅助描述已保存/);
  assert.equal(ui.timers.size, 0);
});

test('photo polling stops on a permanent response error', async t => {
  const ui = openPhotoWithPolling(t, [Object.assign(new Error('记录不存在'), {status:404})]);
  await Promise.resolve();
  await Promise.resolve();
  await ui.tick();
  assert.equal(ui.nodes.get('photo-ai-status').textContent, '记录不存在');
  assert.equal(ui.timers.size, 0);
});
