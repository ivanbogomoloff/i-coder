/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it } from 'vitest';
import { clickDom, queryDom, snapshotDom, typeDom } from './dom-driver';

describe('dom-driver', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="save" title="Save">Save</button>
      <input id="name" placeholder="Name" />
    `;
  });

  it('snapshots interactive elements', () => {
    const items = snapshotDom();
    expect(items.some((item) => item.name === 'Save')).toBe(true);
    expect(items.some((item) => item.placeholder === 'Name')).toBe(true);
  });

  it('queries by text and types into input', async () => {
    const found = queryDom({ text: 'Save' });
    expect(found[0]?.name).toBe('Save');
    await typeDom({ selector: '#name', text: 'demo' });
    expect((document.querySelector('#name') as HTMLInputElement).value).toBe('demo');
  });

  it('clicks a button', async () => {
    let clicked = false;
    document.querySelector('#save')?.addEventListener('click', () => {
      clicked = true;
    });
    await clickDom({ selector: '#save' });
    expect(clicked).toBe(true);
  });

  it('opens a hover submenu before clicking the parent item', async () => {
    document.body.innerHTML = `
      <div class="ctx-subwrap">
        <button id="connections" role="menuitem" aria-haspopup="menu">Соединения</button>
      </div>
    `;
    let entered = false;
    document.querySelector('.ctx-subwrap')?.addEventListener('mouseenter', () => {
      entered = true;
    });
    await clickDom({ selector: '#connections' });
    expect(entered).toBe(true);
  });
});
