<script lang="ts">
  import SettingsSelect from '../SettingsSelect.svelte';
  import {
    TEMPLATE_LANGUAGES,
    removeLiveTemplate,
    templatesFor,
    upsertLiveTemplate,
    type LiveTemplateChange,
    type ResolvedLiveTemplate,
    type TemplateLanguage,
  } from '../../lib/editor/live-templates';
  import { t, tr } from '../../lib/i18n';

  let {
    changes,
    onChange,
  }: {
    changes: LiveTemplateChange[];
    onChange: (next: LiveTemplateChange[]) => void;
  } = $props();

  let language = $state<TemplateLanguage>('php');
  let selected = $state('foreach');

  const rows = $derived(templatesFor(language, changes));
  const current = $derived(rows.find((row) => row.abbreviation === selected) ?? rows[0] ?? null);

  $effect(() => {
    if (!rows.some((row) => row.abbreviation === selected) && rows[0]) {
      selected = rows[0].abbreviation;
    }
  });

  function write(next: ResolvedLiveTemplate, patch: Partial<LiveTemplateChange>) {
    onChange(
      upsertLiveTemplate(changes, {
        language: next.language,
        abbreviation: patch.abbreviation ?? next.abbreviation,
        description: patch.description ?? next.description,
        body: patch.body ?? next.body,
        enabled: patch.enabled ?? next.enabled,
        custom: next.custom,
      }),
    );
  }

  function addCustom() {
    let abbreviation = 'tpl';
    let n = 2;
    const taken = new Set(rows.map((row) => row.abbreviation));
    while (taken.has(abbreviation)) {
      abbreviation = `tpl${n}`;
      n += 1;
    }
    onChange(
      upsertLiveTemplate(changes, {
        language,
        abbreviation,
        description: tr('settings.templates.custom'),
        body: '${0}',
        enabled: true,
        custom: true,
      }),
    );
    selected = abbreviation;
  }

  function removeCustom(row: ResolvedLiveTemplate) {
    onChange(removeLiveTemplate(changes, row.language, row.abbreviation));
  }

  function resetBuiltin(row: ResolvedLiveTemplate) {
    onChange(removeLiveTemplate(changes, row.language, row.abbreviation));
  }
</script>

<section class="live-templates">
  <h3>Live templates</h3>
  <p class="hint">
    {$t('settings.templates.hint.name')}<code>${'{name}'}</code>{$t('settings.templates.hint.field')}<code>${'{0}'}</code>{$t('settings.templates.hint.caret')}<code>$${'{name}'}</code>{$t('settings.templates.hint.php')}<code>$name</code>.
  </p>
  <SettingsSelect
    label={$t('settings.appearance.language')}
    value={language}
    options={TEMPLATE_LANGUAGES.map((lang) => ({ id: lang.id, label: lang.label }))}
    onChange={(id: TemplateLanguage) => {
      language = id;
    }}
  />
  <div class="live-layout">
    <div class="live-list">
      {#each rows as row (row.abbreviation)}
        <button
          type="button"
          class="live-item"
          class:active={current?.abbreviation === row.abbreviation}
          class:off={!row.enabled}
          onclick={() => (selected = row.abbreviation)}
        >
          <span class="abbr">{row.abbreviation}</span>
          <span class="desc">{row.description || (row.custom ? $t('settings.templates.customShort') : '')}</span>
        </button>
      {/each}
      <button class="btn btn-sm" type="button" onclick={addCustom}>{$t('settings.common.add')}</button>
    </div>
    {#if current}
      <div class="live-editor">
        <label class="field">
          <span>{$t('settings.templates.abbreviation')}</span>
          <input
            value={current.abbreviation}
            disabled={!current.custom}
            spellcheck="false"
            autocorrect="off"
            autocapitalize="off"
            autocomplete="off"
            writingsuggestions="false"
            oninput={(e) => {
              const abbreviation = (e.currentTarget as HTMLInputElement).value.trim();
              if (!/^[A-Za-z_][\w]*$/.test(abbreviation)) return;
              if (rows.some((row) => row.abbreviation === abbreviation)) return;
              onChange(
                upsertLiveTemplate(removeLiveTemplate(changes, current.language, current.abbreviation), {
                  ...current,
                  abbreviation,
                  custom: true,
                }),
              );
              selected = abbreviation;
            }}
          />
        </label>
        <label class="field">
          <span>{$t('settings.templates.description')}</span>
          <input
            value={current.description}
            oninput={(e) => write(current, { description: (e.currentTarget as HTMLInputElement).value })}
          />
        </label>
        <label class="check-row">
          <input
            type="checkbox"
            checked={current.enabled}
            onchange={(e) => write(current, { enabled: (e.currentTarget as HTMLInputElement).checked })}
          />
          <span>{$t('settings.templates.enabled')}</span>
        </label>
        <label class="field">
          <span>{$t('settings.templates.template')}</span>
          <textarea
            rows="8"
            spellcheck="false"
            autocorrect="off"
            autocapitalize="off"
            autocomplete="off"
            writingsuggestions="false"
            value={current.body}
            oninput={(e) => write(current, { body: (e.currentTarget as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        <div class="live-actions">
          {#if current.custom}
            <button class="btn btn-sm" type="button" onclick={() => removeCustom(current)}>{$t('settings.common.delete')}</button>
          {:else if current.overridden}
            <button class="btn btn-sm" type="button" onclick={() => resetBuiltin(current)}>{$t('settings.templates.reset')}</button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .live-templates {
    margin-top: 1.5rem;
    padding-top: 1rem;
    border-top: 1px solid var(--border);
    max-width: 52rem;
  }

  h3 {
    margin: 0 0 0.35rem;
    font-size: 0.95rem;
  }

  .hint {
    margin: 0 0 0.9rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
    line-height: 1.45;
  }

  code {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.85em;
  }

  .live-layout {
    display: grid;
    grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr);
    gap: 1rem;
    align-items: start;
  }

  .live-list {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    max-height: 22rem;
    overflow: auto;
  }

  .live-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.1rem;
    width: 100%;
    text-align: left;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.4rem 0.55rem;
    cursor: pointer;
  }

  .live-item.active {
    border-color: var(--accent);
  }

  .live-item.off {
    opacity: 0.55;
  }

  .abbr {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.82rem;
  }

  .desc {
    font-size: 0.72rem;
    color: var(--fg-muted);
  }

  .live-editor textarea {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 0.82rem;
    min-height: 8rem;
    resize: vertical;
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0 0 0.9rem;
    cursor: pointer;
  }

  .live-actions {
    display: flex;
    gap: 0.4rem;
  }

  @container settings-panel (max-width: 720px) {
    .live-layout {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 720px) {
    .live-layout {
      grid-template-columns: 1fr;
    }
  }
</style>
