jest.mock('patchright', () => ({
  chromium: {
    launchPersistentContext: jest.fn(),
  },
}));

import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { chromium, type BrowserContext, type Page } from 'patchright';
import { FicbookSourceProvider } from './ficbook-source.provider';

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
