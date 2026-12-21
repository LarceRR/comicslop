jest.mock('patchright', () => ({
  chromium: {
    launchPersistentContext: jest.fn(),
  },
}));

import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { chromium, type BrowserContext, type Page } from 'patchright';
import { FicbookSourceProvider } from './ficbook-source.provider';

function createImportPage(confirmAge: boolean, confirmationLabel = 'Да, мне есть 18') {
  let currentUrl = 'about:blank';
  let ageNoticeVisible = true;
  let chapterTextReads = 0;

  const confirmation = {
    first: () => confirmation,
    count: jest.fn(async () => confirmAge && /^\s*(?:да[,!:\s]+)?(?:мне есть|мне исполнилось|мне уже|я старше)\s+18(?:\s+лет)?\s*$/i.test(confirmationLabel) ? 1 : 0),
    click: jest.fn(async () => { ageNoticeVisible = false; }),
  };
  const notice = {
    count: jest.fn(async () => ageNoticeVisible ? 1 : 0),
    waitFor: jest.fn(async ({ state }: { state: string }) => {
      if (state === 'hidden' && ageNoticeVisible) throw new Error('Age notice is still visible');
    }),
  };
  const dialog = {
    isVisible: jest.fn(async () => ageNoticeVisible),
    waitFor: notice.waitFor,
    getByText: (pattern: RegExp) => {
      if (pattern.source.includes('текст фанфика')) return notice;
      if (pattern.test(confirmationLabel)) return confirmation;
      return { first: () => ({ count: async () => 0, click: async () => undefined }) };
    },
    getByRole: (role: string, options?: { name?: RegExp }) => {
      if (role === 'button' && options?.name?.test(confirmationLabel)) return confirmation;
      return { first: () => ({ count: async () => 0, click: async () => undefined }) };
    },
  };
  const chapterLink = {
    count: jest.fn(async () => 1),
    getAttribute: jest.fn(async () => '/readfic/12345/1'),
    textContent: jest.fn(async () => 'Начать читать'),
  };
  const contentLocator = {
    waitFor: jest.fn(async () => undefined),
    count: jest.fn(async () => 1),
    innerText: jest.fn(async () => {
      chapterTextReads += 1;
      return 'This is a sufficiently long chapter text used to verify that the source importer proceeds only after the age warning is confirmed. '.repeat(2);
    }),
  };
  const headingLocator = { textContent: jest.fn(async () => 'Chapter 1') };

  const goto = jest.fn(async (url: string) => {
    currentUrl = url;
    return { status: () => 200 };
  });
  const page = {
    isClosed: () => false,
    url: () => currentUrl,
    title: async () => 'Ficbook',
    goto,
    evaluate: jest.fn(async () => ({
      title: 'Test Ficbook work',
      author: 'Test author',
      fandoms: ['Original'],
      pairings: null,
      size: 'Мини',
      tags: ['Драма'],
      genre: null,
      rating: 'R',
      status: 'Завершён',
    })),
    getByRole: jest.fn((role: string) => {
      if (role === 'dialog') return dialog;
      if (role === 'link') return { first: () => chapterLink };
      return { first: () => ({ count: async () => 0 }) };
    }),
    locator: jest.fn((selector: string) => {
      if (selector === '#adultCoverWarning') return dialog;
      if (selector.startsWith('a[href*="/readfic/12345/"]')) {
        return { evaluateAll: async () => [] };
      }
      if (selector === 'h1') return { first: () => headingLocator };
      if (selector.includes('#part_content')) return { first: () => contentLocator };
      return {
        first: () => ({
          count: async (): Promise<number> => 0,
          waitFor: jest.fn(async () => undefined),
          innerText: async (): Promise<string> => '',
          textContent: async (): Promise<string> => '',
        }),
        count: async () => 0,
      };
    }),
  };

  const context = {
    pages: () => [page],
    newPage: jest.fn(async () => page),
    on: jest.fn(),
    close: jest.fn(async () => undefined),
  };
  return {
    page: page as unknown as Page,
    context: context as unknown as BrowserContext,
    goto,
    confirmation,
    getChapterTextReads: () => chapterTextReads,
    isAgeNoticeVisible: () => ageNoticeVisible,
  };
}

function createPage(cardsByPage: Record<number, unknown[]>) {
  let currentUrl = 'about:blank';
  let currentPage = 1;

  const searchBox = {
    count: jest.fn(async () => 1),
    fill: jest.fn(async () => undefined),
    press: jest.fn(async () => undefined),
  };
  const resultsLink = {
    waitFor: jest.fn(async () => undefined),
    getAttribute: jest.fn(async () => '/search_fanfics?query=sample'),
  };

  const goto = jest.fn(async (url: string) => {
    currentUrl = url;
    currentPage = Number(new URL(url).searchParams.get('p') ?? '1');
    return { status: () => 200 };
  });
  const page = {
    isClosed: () => false,
    url: () => currentUrl,
    title: async () => 'Ficbook',
    goto,
    waitForLoadState: jest.fn(async () => undefined),
    getByRole: jest.fn((role: string) => {
      if (role === 'searchbox') return { first: () => searchBox };
      return { first: () => ({ count: async () => 0 }) };
    }),
    getByText: jest.fn(() => ({ count: async () => 0 })),
    locator: jest.fn((selector: string) => {
      if (selector.startsWith('a[href^="/search_fanfics')) {
        return { first: () => resultsLink };
      }
      if (selector === 'article.fanfic-inline') {
        return {
          first: () => ({
            waitFor: jest.fn(async () => undefined),
          }),
          evaluateAll: async () => cardsByPage[currentPage] ?? [],
        };
      }
      return { count: async () => 0 };
    }),
  };

  return { page: page as unknown as Page, goto };
}

describe('FicbookSourceProvider Nest dependency injection', () => {
  it('resolves ConfigService from the Nest provider container', async () => {
    const config = { get: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        FicbookSourceProvider,
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    expect(moduleRef.get(FicbookSourceProvider)).toBeInstanceOf(FicbookSourceProvider);
    await moduleRef.close();
  });
});

describe('FicbookSourceProvider age warning', () => {
  const launch = chromium.launchPersistentContext as jest.Mock;

  beforeEach(() => {
    launch.mockReset();
  });

  const createProvider = (confirmAge: boolean) => {
    const fixture = createImportPage(true);
    launch.mockResolvedValue(fixture.context);
    const configValues: Record<string, unknown> = {
      FICBOOK_ENABLED: true,
      FICBOOK_CONFIRM_AGE_18_PLUS: confirmAge,
      FICBOOK_PROFILE_DIR: '/tmp/comicslop-ficbook-age-test',
      FICBOOK_HEADLESS: true,
      FICBOOK_MIN_REQUEST_INTERVAL_MS: 0,
      FICBOOK_MAX_CHAPTERS: 40,
      FICBOOK_MAX_STORY_CHARS: 120_000,
    };
    const config = { get: (key: string, fallback?: unknown) => configValues[key] ?? fallback } as never;
    return { provider: new FicbookSourceProvider(config), fixture };
  };

  it('does not make an age declaration unless the owner explicitly enables it', async () => {
    const { provider, fixture } = createProvider(false);

    await expect(provider.importWork('12345')).rejects.toThrow('FICBOOK_CONFIRM_AGE_18_PLUS=true');
    expect(fixture.confirmation.click).not.toHaveBeenCalled();
    expect(fixture.getChapterTextReads()).toBe(0);
    await provider.onModuleDestroy();
  });

  it('clicks the affirmative 18+ confirmation and imports the chapter after the notice closes', async () => {
    const { provider, fixture } = createProvider(true);

    const imported = await provider.importWork('12345');

    expect(fixture.confirmation.click).toHaveBeenCalledTimes(1);
    expect(fixture.isAgeNoticeVisible()).toBe(false);
    expect(fixture.getChapterTextReads()).toBeGreaterThan(0);
    expect(imported.chapters).toHaveLength(1);
    expect(imported.totalCharacters).toBeGreaterThan(80);
    await provider.onModuleDestroy();
  });

  it('does not click a non-affirmative age-dialog option', async () => {
    const fixture = createImportPage(true, 'Мне нет 18 лет');
    launch.mockResolvedValue(fixture.context);
    const config = {
      get: (key: string, fallback?: unknown) => ({
        FICBOOK_ENABLED: true,
        FICBOOK_CONFIRM_AGE_18_PLUS: true,
        FICBOOK_PROFILE_DIR: '/tmp/comicslop-ficbook-age-test',
        FICBOOK_HEADLESS: true,
        FICBOOK_MIN_REQUEST_INTERVAL_MS: 0,
        FICBOOK_MAX_CHAPTERS: 40,
        FICBOOK_MAX_STORY_CHARS: 120_000,
      } as Record<string, unknown>)[key] ?? fallback,
    } as never;
    const provider = new FicbookSourceProvider(config);

    await expect(provider.importWork('12345')).rejects.toThrow('подтверждающая кнопка');
    expect(fixture.confirmation.click).not.toHaveBeenCalled();
    expect(fixture.getChapterTextReads()).toBe(0);
    await provider.onModuleDestroy();
  });
});

describe('FicbookSourceProvider search pagination', () => {
  const launch = chromium.launchPersistentContext as jest.Mock;

  beforeEach(() => {
    launch.mockReset();
  });

  it('continues to the next page when excluded tags remove every result on the current page', async () => {
    const { page, goto } = createPage({
      1: [{
        id: '101',
        title: 'Excluded story',
        url: 'https://ficbook.net/readfic/101',
        author: 'Author',
        fandoms: [],
        pairings: null,
        size: 'Мини',
        tags: ['Инцест'],
      }],
      2: [{
        id: '202',
        title: 'Allowed story',
        url: 'https://ficbook.net/readfic/202',
        author: 'Author',
        fandoms: [],
        pairings: null,
        size: 'Мини',
        tags: ['Драма'],
      }],
    });
    const context = {
      pages: () => [page],
      newPage: jest.fn(async () => page),
      on: jest.fn(),
      close: jest.fn(async () => undefined),
    } as unknown as BrowserContext;
    launch.mockResolvedValue(context);

    const configValues: Record<string, unknown> = {
      FICBOOK_ENABLED: true,
      FICBOOK_PROFILE_DIR: '/tmp/comicslop-ficbook-provider-test',
      FICBOOK_HEADLESS: true,
      FICBOOK_MIN_REQUEST_INTERVAL_MS: 1_000,
      FICBOOK_MAX_SEARCH_PAGES: 5,
    };
    const config = {
      get: (key: string, fallback?: unknown) => configValues[key] ?? fallback,
    } as never;

    const provider = new FicbookSourceProvider(config);
    const result = await provider.search({
      query: 'sample',
      limit: 1,
      excludeTags: ['инцест'],
    });

    expect(result.items.map((item) => item.id)).toEqual(['202']);
    expect(result.stats.pagesScanned).toBe(2);
    expect(result.stats.skippedByExcludedTags).toBe(1);
    expect(goto).toHaveBeenCalledWith(
      'https://ficbook.net/search_fanfics?query=sample&p=2#result',
      expect.any(Object),
    );
    await provider.onModuleDestroy();
  });
});

describe('FicbookSourceProvider random work', () => {
  const launch = chromium.launchPersistentContext as jest.Mock;

  beforeEach(() => {
    launch.mockReset();
  });

  it('uses Ficbook’s random-work link and retries works rejected by the supplied filters', async () => {
    let currentUrl = 'about:blank';
    let randomSelection = 0;
    const searchBox = { click: jest.fn(async () => undefined), count: jest.fn(async () => 1) };
    const randomLink = {
      waitFor: jest.fn(async () => undefined),
      click: jest.fn(async () => {
        randomSelection += 1;
        currentUrl = `https://ficbook.net/readfic/${randomSelection === 1 ? '101' : '202'}`;
      }),
    };
    const page = {
      isClosed: () => false,
      url: () => currentUrl,
      title: async () => 'Ficbook',
      goto: jest.fn(async (url: string) => {
        currentUrl = url;
        return { status: () => 200 };
      }),
      waitForLoadState: jest.fn(async () => undefined),
      getByRole: jest.fn((role: string, options?: { name?: RegExp }) => {
        if (role === 'searchbox') return { first: () => searchBox };
        if (role === 'link' && options?.name?.test('Случайная работа')) return randomLink;
        return { first: () => ({ count: async () => 0 }) };
      }),
      locator: jest.fn(() => ({ count: async () => 0 })),
      evaluate: jest.fn(async () => {
        const excluded = currentUrl.endsWith('/101');
        return {
          title: excluded ? 'Excluded work' : 'Allowed work',
          author: 'Author',
          fandoms: [],
          pairings: null,
          size: 'Мини',
          tags: excluded ? ['Инцест'] : ['Драма'],
          genre: null,
          rating: 'R',
          status: 'Завершён',
        };
      }),
    } as unknown as Page;
    const context = {
      pages: () => [page],
      newPage: jest.fn(async () => page),
      on: jest.fn(),
      close: jest.fn(async () => undefined),
    } as unknown as BrowserContext;
    launch.mockResolvedValue(context);
    const configValues: Record<string, unknown> = {
      FICBOOK_ENABLED: true,
      FICBOOK_PROFILE_DIR: '/tmp/comicslop-ficbook-random-test',
      FICBOOK_HEADLESS: true,
      FICBOOK_MIN_REQUEST_INTERVAL_MS: 0,
    };
    const config = { get: (key: string, fallback?: unknown) => configValues[key] ?? fallback } as never;
    const provider = new FicbookSourceProvider(config);

    const result = await provider.randomWork({
      excludeTags: ['Инцест'],
      sizeCategories: ['Мини'],
    });

    expect(result.item.id).toBe('202');
    expect(result.item.title).toBe('Allowed work');
    expect(result.stats).toEqual({ attempts: 2, skippedByExcludedTags: 1, skippedByOtherFilters: 0 });
    expect(searchBox.click).toHaveBeenCalledTimes(2);
    expect(randomLink.click).toHaveBeenCalledTimes(2);
    expect(page.goto).toHaveBeenCalledWith('https://ficbook.net/', expect.any(Object));
    await provider.onModuleDestroy();
  });
});
