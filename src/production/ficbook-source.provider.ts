import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  type OnModuleDestroy,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'patchright';
import {
  ficbookSearchInputSchema,
  ficbookRandomInputSchema,
  getFicbookFilterRejection,
  getFicbookSizeCategory,
  isFicbookWorkId,
  type FicbookImportedWork,
  type FicbookRandomResult,
  type FicbookSearchResult,
  type FicbookWork,
} from './ficbook-source.utils';

const BASE_URL = 'https://ficbook.net';
const EMPTY_RESULTS_PATTERN = /ничего не найдено|фанфики не найдены|по вашему запросу ничего/i;
const AGE_NOTICE_PATTERN = /текст фанфика не предназначен для лиц младше 18 лет/i;
const AGE_CONFIRM_PATTERN = /^\s*(?:да[,!:\s]+)?(?:мне есть|мне исполнилось|мне уже|я старше)\s+18(?:\s+лет)?\s*$/i;

interface ChapterLink {
  path: string;
  title: string;
}

@Injectable()
export class FicbookSourceProvider implements OnModuleDestroy {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private lastNavigationAt = 0;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async onModuleDestroy(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    this.context = null;
    this.page = null;
  }

  async search(input: unknown): Promise<FicbookSearchResult> {
    if (!this.config.get<boolean>('FICBOOK_ENABLED', true)) {
      throw new ServiceUnavailableException('Ficbook source is disabled by FICBOOK_ENABLED=false');
    }

    const parsed = ficbookSearchInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Некорректные параметры поиска Ficbook',
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    return this.withExclusiveBrowser(async () => {
      const browserPage = await this.getPage();
      await this.openPage(browserPage, '/');

      const searchBox = browserPage.getByRole('searchbox').first();
      if (!(await searchBox.count())) {
        throw new ServiceUnavailableException('На Ficbook не найдено поле поиска. Возможно, сайт изменил разметку.');
      }

      await searchBox.fill(parsed.data.query);
      await searchBox.press('Enter');

      const resultsLink = browserPage.locator('a[href^="/search_fanfics?query="]').first();
      try {
        await resultsLink.waitFor({ state: 'visible', timeout: 15_000 });
      } catch {
        throw new ServiceUnavailableException(
          'Ficbook не показал поисковые результаты. Доступ мог быть ограничен или интерфейс сайта изменился.',
        );
      }

      const resultsHref = await resultsLink.getAttribute('href');
      if (!resultsHref) {
        throw new ServiceUnavailableException('Ficbook не вернул ссылку на результаты поиска.');
      }
      await this.openPage(browserPage, resultsHref);
      this.assertFicbookUrl(browserPage.url());
      await this.assertNoChallenge(browserPage);

      const maxPages = this.config.get<number>('FICBOOK_MAX_SEARCH_PAGES', 10);
      const result = new Map<string, FicbookWork>();
      let currentPage = 1;
      let pagesScanned = 0;
      let cardsScanned = 0;
      let skippedByExcludedTags = 0;
      let skippedByOtherFilters = 0;
      let duplicates = 0;

      while (pagesScanned < maxPages && result.size < parsed.data.limit) {
        pagesScanned += 1;
        const firstCard = browserPage.locator('article.fanfic-inline').first();
        await firstCard.waitFor({ state: 'attached', timeout: 15_000 }).catch(async () => {
          const empty = await browserPage.getByText(EMPTY_RESULTS_PATTERN).count().catch(() => 0);
          if (!empty) {
            throw new ServiceUnavailableException(
              'Ficbook не загрузил карточки результатов за отведённое время.',
            );
          }
        });
        const cards = await this.readSearchCards(browserPage);
        if (cards.length === 0) {
          const empty = await browserPage.getByText(EMPTY_RESULTS_PATTERN).count().catch(() => 0);
          if (empty > 0 || pagesScanned > 1) break;
          throw new ServiceUnavailableException(
            'Не удалось найти карточки фанфиков в результатах поиска. Возможно, Ficbook изменил HTML-разметку.',
          );
        }

        for (const work of cards) {
          cardsScanned += 1;
          if (result.has(work.id)) {
            duplicates += 1;
            continue;
          }

          const rejection = getFicbookFilterRejection(work, parsed.data);
          if (rejection === 'excluded_tag') {
            skippedByExcludedTags += 1;
            continue;
          }
          if (rejection) {
            skippedByOtherFilters += 1;
            continue;
          }

          result.set(work.id, work);
          if (result.size >= parsed.data.limit) break;
        }

        if (result.size >= parsed.data.limit || pagesScanned >= maxPages) break;

        currentPage += 1;
        const nextUrl = new URL(browserPage.url());
        nextUrl.searchParams.set('p', String(currentPage));
        nextUrl.hash = 'result';
        await this.openPage(
          browserPage,
          nextUrl.pathname + nextUrl.search + nextUrl.hash,
        );
      }

      return {
        items: Array.from(result.values()).slice(0, parsed.data.limit),
        stats: {
          pagesScanned,
          cardsScanned,
          skippedByExcludedTags,
          skippedByOtherFilters,
          duplicates,
          hasMore: pagesScanned >= maxPages && result.size < parsed.data.limit,
        },
      };
    });
  }

  async randomWork(input: unknown): Promise<FicbookRandomResult> {
    if (!this.config.get<boolean>('FICBOOK_ENABLED', true)) {
      throw new ServiceUnavailableException('Ficbook source is disabled by FICBOOK_ENABLED=false');
    }

    const parsed = ficbookRandomInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Некорректные фильтры случайного фанфика Ficbook',
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    return this.withExclusiveBrowser(async () => {
      const browserPage = await this.getPage();
      const maxAttempts = 10;
      let skippedByExcludedTags = 0;
      let skippedByOtherFilters = 0;

      for (let attempts = 1; attempts <= maxAttempts; attempts += 1) {
        await this.openPage(browserPage, '/');

        const searchBox = browserPage.getByRole('searchbox').first();
        if (!(await searchBox.count().catch(() => 0))) {
          throw new ServiceUnavailableException('На главной Ficbook не найдено поле поиска.');
        }

        await searchBox.click();
        const randomLink = browserPage.getByRole('link', { name: /Случайная работа/i });
        try {
          await randomLink.waitFor({ state: 'visible', timeout: 15_000 });
          await randomLink.click();
          await browserPage.waitForLoadState('domcontentloaded');
          await browserPage.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
        } catch (error) {
          throw new ServiceUnavailableException(
            'Не удалось открыть «Случайную работу» на Ficbook: ' +
              (error instanceof Error ? error.message.slice(0, 180) : 'ошибка перехода'),
          );
        }

        this.assertFicbookUrl(browserPage.url());
        await this.assertNoChallenge(browserPage);

        const match = new URL(browserPage.url()).pathname.match(/^\/readfic\/(\d+)(?:\/\d+)?\/?$/);
        if (!match?.[1]) {
          throw new ServiceUnavailableException(
            'Ссылка «Случайная работа» не открыла страницу фанфика. Возможно, Ficbook изменил механизм случайного выбора.',
          );
        }

        const work = await this.readWorkMetadata(browserPage, match[1]);
        const rejection = getFicbookFilterRejection(work, parsed.data);
        if (!rejection) {
          return {
            item: work,
            stats: { attempts, skippedByExcludedTags, skippedByOtherFilters },
          };
        }
        if (rejection === 'excluded_tag') skippedByExcludedTags += 1;
        else skippedByOtherFilters += 1;
      }

      throw new ConflictException(
        'За ' + maxAttempts + ' попыток Ficbook не выдал случайную работу, подходящую под фильтры. ' +
          'Исключено по нежелательным меткам: ' + skippedByExcludedTags +
          '; по другим фильтрам: ' + skippedByOtherFilters + '. Ослабь фильтры и повтори.',
      );
    });
  }

  async importWork(workId: string): Promise<FicbookImportedWork> {
    if (!this.config.get<boolean>('FICBOOK_ENABLED', true)) {
      throw new ServiceUnavailableException('Ficbook source is disabled by FICBOOK_ENABLED=false');
    }
    if (!isFicbookWorkId(workId)) {
      throw new BadRequestException('Некорректный ID фанфика Ficbook');
    }

    return this.withExclusiveBrowser(async () => {
      let browserPage = await this.getPage();
      await this.openPage(browserPage, '/readfic/' + workId);
      const metadata = await this.readWorkMetadata(browserPage, workId);
      const initialPath = new URL(browserPage.url()).pathname;
      let chapterLinks = await this.readChapterLinks(browserPage, workId);

      if (chapterLinks.length === 0) {
        const firstChapter = await this.findFirstChapterLink(browserPage, workId);
        if (firstChapter) chapterLinks = [firstChapter];
        else if (this.isChapterPath(initialPath, workId)) {
          chapterLinks = [{ path: initialPath, title: metadata.title }];
        }
      }

      if (chapterLinks.length === 0) {
        throw new ServiceUnavailableException(
          'Не удалось найти главы выбранного фанфика. Работа может быть недоступна или её структура изменилась.',
        );
      }

      const maxChapters = this.config.get<number>('FICBOOK_MAX_CHAPTERS', 40);
      if (chapterLinks.length > maxChapters) {
        throw new PayloadTooLargeException(
          `У фанфика больше ${maxChapters} глав. Увеличь FICBOOK_MAX_CHAPTERS или выбери более короткую работу.`,
        );
      }

      const maxCharacters = this.config.get<number>('FICBOOK_MAX_STORY_CHARS', 120_000);
      const visited = new Set<string>();
      const chapters: FicbookImportedWork['chapters'] = [];
      const chapterTexts: string[] = [];
      let totalCharacters = 0;
      let totalWords = 0;

      for (let index = 0; index < chapterLinks.length; index += 1) {
        const chapter = chapterLinks[index];
        if (!chapter || visited.has(chapter.path)) continue;
        visited.add(chapter.path);

        const currentPath = new URL(browserPage.url()).pathname;
        if (currentPath !== chapter.path) {
          browserPage = await this.getPage();
          await this.openPage(browserPage, chapter.path);
        }

        await this.assertNoChallenge(browserPage);
        await this.assertAgeNotice(browserPage);

        const chapterContent = await this.extractChapterText(browserPage);
        if (!chapterContent || chapterContent.text.length < 80) {
          throw new ServiceUnavailableException(
            `Не удалось извлечь текст главы ${index + 1}. Импорт остановлен, чтобы не передать раскадровщику неполный текст.`,
          );
        }

        totalCharacters += chapterContent.text.length;
        if (totalCharacters > maxCharacters) {
          throw new PayloadTooLargeException(
            `Текст фанфика превысил лимит ${maxCharacters} символов. Увеличь FICBOOK_MAX_STORY_CHARS или выбери более короткую работу.`,
          );
        }

        totalWords += chapterContent.wordCount;
        const chapterTitle = chapterContent.title || chapter.title || `Глава ${index + 1}`;
        chapters.push({
          order: chapters.length + 1,
          title: chapterTitle,
          wordCount: chapterContent.wordCount,
        });
        chapterTexts.push(`Глава ${chapters.length}: ${chapterTitle}\n\n${chapterContent.text}`);

        const discovered = await this.readChapterLinks(browserPage, workId);
        for (const next of discovered) {
          if (!visited.has(next.path) && !chapterLinks.some((item) => item.path === next.path)) {
            chapterLinks.push(next);
          }
        }
        const nextChapter = await this.findNextChapterLink(browserPage, workId, visited);
        if (nextChapter && !chapterLinks.some((item) => item.path === nextChapter.path)) {
          chapterLinks.push(nextChapter);
        }
        if (chapterLinks.length > maxChapters) {
          throw new PayloadTooLargeException(
            `Количество глав превысило лимит ${maxChapters}. Увеличь FICBOOK_MAX_CHAPTERS или выбери более короткую работу.`,
          );
        }
      }

      if (chapters.length === 0) {
        throw new ServiceUnavailableException('Ficbook не вернул доступного текста глав.');
      }

      return {
        ...metadata,
        fullText: chapterTexts.join('\n\n---\n\n'),
        chapters,
        totalWords,
        totalCharacters,
      };
    });
  }

  private async withExclusiveBrowser<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTail;
    let release: () => void = () => {};
    this.operationTail = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async getPage(): Promise<Page> {
    if (!this.context) {
      const profileDirectory = resolve(
        this.config.get<string>('FICBOOK_PROFILE_DIR', './var/ficbook-profile'),
      );
      await mkdir(profileDirectory, { recursive: true });
      this.context = await chromium.launchPersistentContext(profileDirectory, {
        headless: this.config.get<boolean>('FICBOOK_HEADLESS', true),
        locale: 'ru-RU',
        timezoneId: this.config.get<string>('OWNER_TIMEZONE', 'Europe/Amsterdam'),
        viewport: null,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      this.context.on('close', () => {
        this.context = null;
        this.page = null;
      });
    }

    if (!this.page || this.page.isClosed()) {
      this.page = this.context.pages()[0] ?? (await this.context.newPage());
    }
    return this.page;
  }

  private async openPage(browserPage: Page, path: string): Promise<void> {
    const target = new URL(path, BASE_URL);
    this.assertFicbookUrl(target.toString());

    const minimumInterval = this.config.get<number>('FICBOOK_MIN_REQUEST_INTERVAL_MS', 3_000);
    const jitter = Math.floor(Math.random() * 1_000);
    const delay = minimumInterval + jitter - (Date.now() - this.lastNavigationAt);
    if (delay > 0) await new Promise((resolvePromise) => setTimeout(resolvePromise, delay));
    this.lastNavigationAt = Date.now();

    let response;
    try {
      response = await browserPage.goto(target.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });
    } catch (error) {
      throw new ServiceUnavailableException(
        `Не удалось открыть Ficbook: ${error instanceof Error ? error.message.slice(0, 180) : 'ошибка навигации'}`,
      );
    }

    if (response && response.status() >= 400) {
      if (response.status() === 403) {
        await this.assertNoChallenge(browserPage);
      }
      throw new HttpException(`Ficbook вернул HTTP ${response.status()}`, response.status());
    }

    this.assertFicbookUrl(browserPage.url());
    await this.assertNoChallenge(browserPage);
  }

  private assertFicbookUrl(value: string): void {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new BadRequestException('Некорректный URL Ficbook');
    }
    if (
      url.protocol !== 'https:' ||
      (url.hostname !== 'ficbook.net' && !url.hostname.endsWith('.ficbook.net'))
    ) {
      throw new BadRequestException('Переход за пределы домена Ficbook заблокирован');
    }
  }

  private async assertNoChallenge(browserPage: Page): Promise<void> {
    const challenge = await browserPage
      .locator(
        'iframe[src*="captcha"], iframe[src*="challenge"], input[name*="captcha"], #challenge-form, .cf-browser-verification',
      )
      .count()
      .catch(() => 0);
    const title = await browserPage.title().catch(() => '');
    const pathname = new URL(browserPage.url()).pathname;
    if (
      challenge > 0 ||
      /captcha|challenge/i.test(pathname) ||
      /just a moment|attention required|checking your browser|проверка безопасности/i.test(title)
    ) {
      throw new ConflictException(
        'Ficbook запросил проверку безопасности. Автоматически CAPTCHA не решается; проверь доступ вручную и повтори запрос.',
      );
    }
  }

  private async assertAgeNotice(browserPage: Page): Promise<void> {
    const adultWarning = browserPage.locator('#adultCoverWarning');
    const adultWarningVisible = await adultWarning.isVisible().catch(() => false);
    const dialog = browserPage.getByRole('dialog');
    const dialogNotice = dialog.getByText(AGE_NOTICE_PATTERN);
    const dialogNoticeVisible = (await dialogNotice.count().catch(() => 0)) > 0;

    if (!adultWarningVisible && !dialogNoticeVisible) return;

    if (!this.config.get<boolean>('FICBOOK_CONFIRM_AGE_18_PLUS', false)) {
      throw new ConflictException(
        'Ficbook требует подтверждения 18+. Для автоматического подтверждения владельцем 18+ установи FICBOOK_CONFIRM_AGE_18_PLUS=true.',
      );
    }

    const warningRoot = adultWarningVisible ? adultWarning : dialog;
    const notice = adultWarningVisible ? adultWarning : dialogNotice;
    const confirmationButton = warningRoot
      .getByRole('button', { name: AGE_CONFIRM_PATTERN })
      .first();

    if ((await confirmationButton.count().catch(() => 0)) > 0) {
      await confirmationButton.click();
    } else {
      const confirmationText = warningRoot.getByText(AGE_CONFIRM_PATTERN).first();
      if ((await confirmationText.count().catch(() => 0)) === 0) {
        throw new ConflictException(
          'Предупреждение Ficbook 18+ найдено, но кнопка «Да, мне есть 18» не найдена. Импорт остановлен.',
        );
      }
      await confirmationText.click();
    }

    try {
      await notice.waitFor({ state: 'hidden', timeout: 5_000 });
    } catch {
      throw new ConflictException(
        'Ficbook не закрыл предупреждение 18+ после подтверждения. Импорт остановлен.',
      );
    }
  }

  private isChapterPath(pathname: string, workId: string): boolean {
    return new RegExp(`^/readfic/${workId}/\\d+$`).test(pathname);
  }

  private async readSearchCards(browserPage: Page): Promise<FicbookWork[]> {
    const cards = await browserPage.locator('article.fanfic-inline').evaluateAll((articles) =>
      articles.map((article) => {
        const titleLink = article.querySelector<HTMLAnchorElement>('h3 a[href*="/readfic/"]');
        if (!titleLink) return null;

        const fields = new Map<string, string>();
        for (const term of article.querySelectorAll('dt')) {
          const value = term.nextElementSibling;
          if (value) fields.set((term.textContent ?? '').trim().replace(/:$/, ''), (value.textContent ?? '').trim());
        }

        const url = new URL(titleLink.getAttribute('href') ?? '', location.origin);
        if (url.protocol !== 'https:' || url.hostname !== 'ficbook.net' || !url.pathname.startsWith('/readfic/')) return null;
        const author = article.querySelector<HTMLAnchorElement>('a[href*="/authors/"]');
        const size = fields.get('Размер') ?? null;
        return {
          id: url.pathname.split('/').filter(Boolean)[1] ?? '',
          title: (titleLink.textContent ?? '').trim(),
          url: `${url.origin}${url.pathname}`,
          author: author?.textContent?.trim() || fields.get('Автор') || null,
          fandoms: (fields.get('Фэндом') ?? '').split(/\s{2,}/).map((value) => value.trim()).filter(Boolean),
          pairings: fields.get('Пэйринг и персонажи') ?? null,
          size,
          tags: Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href^="/tags/"]'))
            .map((tag) => (tag.textContent ?? '').trim())
            .filter(Boolean),
        };
      }),
    );

    return cards
      .filter((card): card is NonNullable<typeof card> => Boolean(card?.id && card.title))
      .map((card) => ({
        ...card,
        sizeCategory: getFicbookSizeCategory(card.size ?? ''),
        genre: null,
        rating: null,
        status: null,
      }));
  }

  private async readWorkMetadata(browserPage: Page, workId: string): Promise<FicbookWork> {
    const metadata = await browserPage.evaluate(() => {
      const header = document.querySelector<HTMLElement>('section.chapter-info > header');
      if (!header) return null;

      const fields: Record<string, string> = {};
      for (const label of header.querySelectorAll('strong')) {
        const name = (label.textContent ?? '').trim().replace(/:$/, '');
        const value = label.parentElement?.textContent?.replace(label.textContent ?? '', '').trim();
        if (value) fields[name] = value;
      }

      const factLines = (header.querySelector(':scope > div')?.textContent ?? '')
        .split('\n').map((line) => line.trim()).filter(Boolean);
      return {
        title: header.querySelector('h1')?.textContent?.trim() ?? '',
        author: Array.from(header.querySelectorAll<HTMLAnchorElement>('a[href*="/authors/"]'))
          .map((link) => link.textContent?.trim() ?? '').find(Boolean) ?? null,
        fandoms: fields['Фэндом'] ? [fields['Фэндом']] : [],
        pairings: fields['Пэйринг и персонажи'] ?? null,
        size: fields['Размер'] ?? null,
        tags: Array.from(header.querySelectorAll<HTMLAnchorElement>('a[href^="/tags/"]'))
          .map((tag) => (tag.textContent ?? '').trim()).filter(Boolean),
        genre: factLines.find((line) => ['Джен', 'Гет', 'Слэш', 'Фемслэш', 'Смешанная'].includes(line)) ?? null,
        rating: factLines.find((line) => /^(G|PG|PG-13|R|NC-17|NC-21|NC-18)$/i.test(line)) ?? null,
        status: factLines.find((line) => /^(Завершён|В процессе|Заморожен|Закончен)$/i.test(line)) ?? null,
      };
    });

    if (!metadata?.title) {
      throw new ServiceUnavailableException('Не удалось извлечь карточку фанфика с Ficbook.');
    }

    return {
      id: workId,
      title: metadata.title,
      url: `${BASE_URL}/readfic/${workId}`,
      author: metadata.author,
      fandoms: metadata.fandoms,
      pairings: metadata.pairings,
      size: metadata.size,
      sizeCategory: getFicbookSizeCategory(metadata.size ?? ''),
      tags: metadata.tags,
      genre: metadata.genre,
      rating: metadata.rating,
      status: metadata.status,
    };
  }

  private async readChapterLinks(browserPage: Page, workId: string): Promise<ChapterLink[]> {
    const links = await browserPage.locator(`a[href*="/readfic/${workId}/"]`).evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        href: (anchor as HTMLAnchorElement).getAttribute('href') ?? '',
        title: (anchor.textContent ?? '').trim(),
      })),
    );

    const seen = new Set<string>();
    const result: ChapterLink[] = [];
    for (const link of links) {
      try {
        const url = new URL(link.href, BASE_URL);
        if (url.hostname !== 'ficbook.net' || !this.isChapterPath(url.pathname, workId) || seen.has(url.pathname)) {
          continue;
        }
        seen.add(url.pathname);
        result.push({ path: url.pathname, title: link.title });
      } catch {
        continue;
      }
    }
    return result;
  }

  private async findFirstChapterLink(browserPage: Page, workId: string): Promise<ChapterLink | null> {
    for (const name of [/^Начать читать$/i, /^Начать чтение$/i, /^Читать$/i]) {
      const link = browserPage.getByRole('link', { name }).first();
      if ((await link.count().catch(() => 0)) > 0) {
        const href = await link.getAttribute('href');
        const resolved = this.resolveChapterPath(href, workId);
        if (resolved) return { path: resolved, title: (await link.textContent())?.trim() ?? '' };
      }
    }

    const partLink = browserPage.locator('a.part-link').first();
    if ((await partLink.count().catch(() => 0)) > 0) {
      const href = await partLink.getAttribute('href');
      const resolved = this.resolveChapterPath(href, workId);
      if (resolved) return { path: resolved, title: (await partLink.textContent())?.trim() ?? '' };
    }

    return (await this.readChapterLinks(browserPage, workId))[0] ?? null;
  }

  private async findNextChapterLink(
    browserPage: Page,
    workId: string,
    visited: Set<string>,
  ): Promise<ChapterLink | null> {
    const links = await browserPage.locator(`a[href*="/readfic/${workId}/"]`).evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        href: (anchor as HTMLAnchorElement).getAttribute('href') ?? '',
        title: (anchor.textContent ?? '').trim(),
      })),
    );
    const next = links.find((link) => /следующая|далее|вперёд|вперед|next/i.test(link.title));
    if (!next) return null;
    const path = this.resolveChapterPath(next.href, workId);
    return path && !visited.has(path) ? { path, title: next.title } : null;
  }

  private resolveChapterPath(href: string | null, workId: string): string | null {
    if (!href) return null;
    try {
      const url = new URL(href, BASE_URL);
      return url.hostname === 'ficbook.net' && this.isChapterPath(url.pathname, workId)
        ? url.pathname + url.search + url.hash
        : null;
    } catch {
      return null;
    }
  }

  private async extractChapterText(browserPage: Page): Promise<{ title: string; text: string; wordCount: number } | null> {
    const selectors = [
      '#part_content',
      '#chapter-content',
      '.chapter-content',
      '.chapter-text',
      '.text-content',
      '.fanfic-text',
      '.part-content',
      'article .text',
      '.content .text',
      '.chapter .text',
    ];

    await browserPage.locator(selectors.join(', ')).first()
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => undefined);

    let text = '';
    for (const selector of selectors) {
      const locator = browserPage.locator(selector).first();
      if (!(await locator.count().catch(() => 0))) continue;
      const candidate = await locator.innerText({ timeout: 2_000 }).catch(() => '');
      if (candidate.trim().length > 80) {
        text = candidate.trim();
        break;
      }
    }

    if (!text) {
      text = await browserPage.evaluate(() => {
        const candidates: Array<{ text: string; length: number }> = [];
        for (const element of document.querySelectorAll('div, article, section')) {
          if (element.querySelector('h1')) continue;
          const paragraphs = element.querySelectorAll('p');
          if (paragraphs.length < 2) continue;
          const content = Array.from(paragraphs).map((paragraph) => paragraph.innerText || '').join('\n\n').trim();
          if (content.length > 200) candidates.push({ text: content, length: content.length });
        }
        candidates.sort((a, b) => b.length - a.length);
        return candidates[0]?.text ?? '';
      }).catch(() => '');
    }

    if (!text) return null;
    const title = await browserPage.locator('h1').first().textContent().catch(() => '') ?? '';
    return {
      title: title.trim(),
      text,
      wordCount: text.split(/\s+/).filter(Boolean).length,
    };
  }
}
