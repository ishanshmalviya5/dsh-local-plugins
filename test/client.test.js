import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const clientPath = new URL('../client/client.js', import.meta.url);

test('Cordis client entrypoint registers settings and sidebar slots', () => {
  let moduleDescriptor;
  const window = {
    __ModuleLoader__: {
      load(descriptor) {
        moduleDescriptor = descriptor;
      },
    },
  };
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), { window });
  assert.equal(moduleDescriptor.id, 'dsh-local-plugins');

  const react = {};
  const ui = {};
  const entry = moduleDescriptor.factory((id) => {
    if (id === 'react') return react;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return ui;
    throw new Error(`unexpected client dependency: ${id}`);
  });
  assert.deepEqual(Object.keys(entry).sort(), ['apply', 'inject', 'name']);
  assert.equal(entry.name, 'dsh-local-plugins');
  assert.deepEqual(Array.from(entry.inject), ['slots']);

  const injections = [];
  const registrations = [];
  const ctx = {
    slots: {
      inject(name, register) {
        injections.push(name);
        register();
      },
      register(definition, component) {
        registrations.push({ definition, component });
      },
    },
  };
  entry.apply(ctx);

  assert.deepEqual(injections, ['settings.section', 'sidebar.footer.action']);
  assert.equal(registrations.length, 2);
  const [settings, sidebar] = registrations;
  assert.equal(settings.definition.name, 'settings.section');
  assert.equal(settings.definition.id, 'local-plugins');
  assert.equal(settings.definition.order, 45);
  assert.equal(settings.definition.label(), 'Local Plugins');
  assert.equal(sidebar.definition.name, 'sidebar.footer.action');
  assert.equal(sidebar.definition.id, 'local-plugins-badge');
  assert.equal(sidebar.definition.order, 60);
  assert.equal(typeof settings.component, 'function');
  assert.equal(typeof sidebar.component, 'function');

  const settingsInjection = settings.definition.inject();
  const sidebarInjection = sidebar.definition.inject();
  assert.equal(settingsInjection.ctx, ctx);
  assert.equal(sidebarInjection.ctx, ctx);
  assert.equal(settingsInjection.store, sidebarInjection.store);
});
