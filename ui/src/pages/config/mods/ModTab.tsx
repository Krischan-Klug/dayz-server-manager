import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { MODULES, type ModuleId } from '../../../../../src/shared/modules';
import type { ModSettings, ModSettingsChange, ModSettingsFile, ModSettingsSection } from '../../../../../src/shared/types';
import { api, isStale } from '../../../api';
import { useLoad, useNotify } from '../../../async';
import { Banner, Empty, FormSection, Loaded, LoadingCard, ModTag } from '../../../components';
import { useConfirm } from '../../../dialog';
import { replaceRouteQuery, useRouteQuery } from '../../../navigation';
import { StopNotice, usePlayersOnline, useServerOperation } from '../../../status';
import { SettingsForm } from '../SettingsForm';
import { changesOf, draftOf, rebased, searched, withValue, type Draft } from './draft';
import { EditingContext, SettingFields } from './ModFields';
import './ModTab.css';

/** A page of a module's tab that is a component of its own, such as the admins of COT. */
export interface CustomPage {
  id: string;
  title: string;
  component: ComponentType;
}

interface TabPage {
  id: string;
  title: string;
}

/** The address of a page and the search, in the query of the section's route, so changing them asks nothing. */
function usePageQuery() {
  const query = useRouteQuery();
  const set = (page: string | null, search: string) => {
    const next = new URLSearchParams();
    if (page) next.set('page', page);
    if (search) next.set('search', search);
    replaceRouteQuery(next);
  };
  return { page: query.get('page'), search: query.get('search') ?? '', set };
}

/** The row above a tab's pages: a tab for each page, and the search where there are settings. */
function PageBar({ module, pages, current, search }: { module: ModuleId; pages: TabPage[]; current: string; search?: boolean }) {
  const query = usePageQuery();
  if (pages.length < 2 && !search) return null;
  return (
    <div className="mod-bar">
      {pages.length > 1 && (
        <nav className="page-tabs" aria-label="Pages">
          {pages.map((page) => (
            <button
              key={page.id}
              type="button"
              className={page.id === current && !query.search ? 'active' : ''}
              aria-current={page.id === current && !query.search ? 'page' : undefined}
              onClick={() => query.set(page.id, '')}
            >
              {page.title}
            </button>
          ))}
        </nav>
      )}
      {search && (
        <input
          type="search"
          className="mod-search"
          aria-label={`Search the settings of ${MODULES[module].title}`}
          placeholder="Search settings"
          value={query.search}
          onChange={(event) => query.set(query.page, event.target.value)}
        />
      )}
    </div>
  );
}

/**
 * The tab of a mod module under Config → Mods: its pages, as the module declares them (see
 * docs/mod-modules.md), and pages of its own. With settings, one save covers every page.
 */
export function ModTab({ module, settings = true, custom = [] }: { module: ModuleId; settings?: boolean; custom?: CustomPage[] }) {
  return settings ? <SettingsTab module={module} custom={custom} /> : <CustomTab module={module} custom={custom} />;
}

function CustomTab({ module, custom }: { module: ModuleId; custom: CustomPage[] }) {
  const { page } = usePageQuery();
  const current = custom.find((candidate) => candidate.id === page) ?? custom[0]!;
  return (
    <div className="stack">
      <PageBar module={module} pages={custom} current={current.id} />
      <current.component />
    </div>
  );
}

/** What a file that cannot be shown says on its page. */
function FileNotice({ module, file }: { module: ModuleId; file: ModSettingsFile }) {
  const name = file.path.split('/').pop();
  return (
    <Banner kind="warn">
      {file.state === 'missing' ? (
        <>
          {name} is not there yet: the mod writes it when the server starts. Start the server once. <ModTag module={module} />
        </>
      ) : (
        <>
          {name} holds no valid JSON ({file.error}). <a href={filesLink(file.path)}>Fix it under Config → Files</a>
        </>
      )}
    </Banner>
  );
}

const filesLink = (path: string) => `#/config/files?path=${encodeURIComponent(path)}`;

function SettingsTab({ module, custom }: { module: ModuleId; custom: CustomPage[] }) {
  const settings = useLoad(() => api.modSettings(module));
  const { data, reload, setData } = settings;
  const [draft, setDraft] = useState<Draft>();
  const [generation, setGeneration] = useState(0);
  const [problems, setProblems] = useState<Record<string, string>>({});
  /** Why the last save was refused: a file changed on the server; the changes typed were carried over */
  const [conflict, setConflict] = useState<string>();
  /** Changes to carry over to the settings the next load brings */
  const carry = useRef<ModSettingsChange[] | null>(null);
  const { run, follow, locked, up } = useServerOperation(() => void reload());
  const confirm = useConfirm();
  const notify = useNotify();
  const online = usePlayersOnline();
  const query = usePageQuery();

  // Every load sets the draft to the files, with the changes carried over after a refused save.
  useEffect(() => {
    if (!data) return;
    setDraft(carry.current ? rebased(data, carry.current) : draftOf(data));
    carry.current = null;
    setGeneration((count) => count + 1);
  }, [data]);

  const report = useCallback((key: string, problem: string | undefined) => {
    setProblems((previous) => {
      if (previous[key] === problem) return previous;
      const next = { ...previous };
      if (problem === undefined) delete next[key];
      else next[key] = problem;
      return next;
    });
  }, []);
  const setValue = useCallback((file: string, path: (string | number)[], value: unknown) => setDraft((previous) => previous && withValue(previous, file, path, value)), []);

  if (!data || !draft) return <LoadingCard error={settings.error} onRetry={() => void reload()} />;

  const changes = changesOf(data, draft);
  const declared: TabPage[] = data.pages;
  const pages = [...declared, ...custom];
  const current = pages.find((page) => page.id === query.page) ?? pages[0];
  const customPage = !query.search && custom.find((page) => page.id === current?.id);
  const page = data.pages.find((candidate) => candidate.id === current?.id);
  const paths = Object.fromEntries(data.files.map((file) => [file.id, file.path]));

  const save = async () => {
    const request = { changes, revisions: Object.fromEntries(data.files.flatMap((file) => (file.revision ? [[file.id, file.revision]] : []))) };
    if (up) {
      const confirmed = await confirm({
        title: 'Save and restart?',
        message: <StopNotice online={online}>The server stops, the settings are saved, and it starts again: the mod reads its files when the server starts and writes them while it runs.</StopNotice>,
        action: 'Save and restart',
        danger: true,
      });
      if (!confirmed) return;
    }
    let refused: string | undefined;
    let answer: ModSettings | { ok: true } | undefined;
    const sent = await run(async () => {
      try {
        answer = await api.saveModSettings(module, request);
      } catch (error) {
        if (!isStale(error)) throw error;
        refused = error instanceof Error ? error.message : 'A file changed on the server';
      }
    });
    if (!sent) return;
    if (refused) {
      // As in the config forms: the files as they are now become the saved state, the changes typed stay on top.
      carry.current = changes;
      setConflict(`${refused.replace(/ Reload and try again\.$/, '')} Its values are shown now, with your changes on top: check them and save again.`);
      await reload();
      return;
    }
    setConflict(undefined);
    if (answer && 'pages' in answer) {
      notify('Saved');
      setData(answer);
    } else await follow('Saved');
  };

  const discard = () => {
    setDraft(draftOf(data));
    setGeneration((count) => count + 1);
    setConflict(undefined);
  };

  const found = searched(data.pages, query.search);
  const sections: ModSettingsSection[] = query.search ? found : (page?.sections ?? []);
  const shownFiles = query.search ? [] : data.files.filter((file) => page?.files?.includes(file.id));

  return (
    <div className="stack">
      <PageBar module={module} pages={pages} current={current?.id ?? ''} search />
      {customPage ? (
        <customPage.component />
      ) : (
        <EditingContext.Provider value={{ draft, setValue, report, generation, paths }}>
          <SettingsForm
            title={
              <>
                {query.search ? 'Search results' : (page?.title ?? 'Settings')}
                <ModTag module={module} />
              </>
            }
            dirty={changes.length > 0}
            changes={changes.length}
            invalid={Object.keys(problems).length > 0}
            pending={locked}
            saveLabel={up ? 'Save and restart' : 'Save'}
            onSave={() => void save()}
            onDiscard={discard}
          >
            <Loaded state={settings}>
              {() => (
                <>
                  {conflict && <Banner kind="warn">{conflict}</Banner>}
                  {page?.help && !query.search && <p className="hint">{page.help}</p>}
                  {shownFiles
                    .filter((file) => file.state !== 'ok')
                    .map((file) => (
                      <FileNotice key={file.id} module={module} file={file} />
                    ))}
                  {query.search && sections.length === 0 && <Empty>No setting matches “{query.search}”</Empty>}
                  {sections.map((section) => (
                    <FormSection key={`${section.title}|${section.file}`} title={section.title} help={section.help}>
                      <SettingFields fields={section.fields} file={section.file ?? ''} />
                    </FormSection>
                  ))}
                  <FileLinks files={shownFiles} />
                </>
              )}
            </Loaded>
          </SettingsForm>
        </EditingContext.Provider>
      )}
    </div>
  );
}

/** Where the values of a page come from, each file with a link to it under Config → Files. */
function FileLinks({ files }: { files: ModSettingsFile[] }): ReactNode {
  if (files.length === 0) return null;
  return (
    <p className="hint mod-files">
      {files.map((file) => (
        <span key={file.id}>
          <code>{file.path}</code> <a href={filesLink(file.path)}>Open in Files</a>
        </span>
      ))}
    </p>
  );
}
