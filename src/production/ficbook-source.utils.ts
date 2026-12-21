import { z } from 'zod';

export const FICBOOK_SIZE_CATEGORIES = ['Драббл', 'Мини', 'Миди', 'Макси'] as const;

export const ficbookSearchInputSchema = z.object({
  query: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(20).default(10),
  sizeCategories: z.array(z.enum(FICBOOK_SIZE_CATEGORIES)).max(4).default([]),
  includeTags: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  excludeTags: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
});

export type FicbookSearchInput = z.infer<typeof ficbookSearchInputSchema>;

export const ficbookRandomInputSchema = z.object({
  sizeCategories: z.array(z.enum(FICBOOK_SIZE_CATEGORIES)).max(4).default([]),
  includeTags: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  excludeTags: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
});

export interface FicbookRandomResult {
  item: FicbookWork;
  stats: { attempts: number; skippedByExcludedTags: number; skippedByOtherFilters: number };
}

export interface FicbookWork {
  id: string;
  title: string;
  url: string;
  author: string | null;
  fandoms: string[];
  pairings: string | null;
  size: string | null;
  sizeCategory: (typeof FICBOOK_SIZE_CATEGORIES)[number] | null;
  tags: string[];
  genre: string | null;
  rating: string | null;
  status: string | null;
}

export interface FicbookSearchResult {
  items: FicbookWork[];
  stats: {
    pagesScanned: number;
    cardsScanned: number;
    skippedByExcludedTags: number;
    skippedByOtherFilters: number;
    duplicates: number;
    hasMore: boolean;
  };
}

export interface FicbookImportedWork extends FicbookWork {
  fullText: string;
  chapters: Array<{ order: number; title: string; wordCount: number }>;
  totalWords: number;
  totalCharacters: number;
}

export function normalizeFicbookValue(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ').trim();
}

export function getFicbookSizeCategory(size: string): FicbookWork['sizeCategory'] {
  const declared = size.match(/(?:^|\s)(?:планируется\s+)?(драббл|мини|миди|макси)(?=$|[\s,])/i)?.[1];
  if (declared) {
    return FICBOOK_SIZE_CATEGORIES.find(
      (category) => normalizeFicbookValue(category) === normalizeFicbookValue(declared),
    ) ?? null;
  }

  const pageCountMatch = size.match(/([\d][\d \u00a0]*)\s+страниц(?:а|ы)?/i);
  if (!pageCountMatch) return null;

  const pageCountText = pageCountMatch[1];
  if (pageCountText === undefined) return null;

  const pageCount = Number(pageCountText.replace(/\D/g, ''));
  if (!Number.isFinite(pageCount) || pageCount < 1) return null;
  if (pageCount <= 1) return 'Драббл';
  if (pageCount <= 20) return 'Мини';
  if (pageCount <= 70) return 'Миди';
  return 'Макси';
}

export type FicbookFilterRejection = 'excluded_tag' | 'required_tag' | 'size_category' | null;

export function getFicbookFilterRejection(
  work: Pick<FicbookWork, 'tags' | 'sizeCategory'>,
  filters: Pick<FicbookSearchInput, 'sizeCategories' | 'includeTags' | 'excludeTags'>,
): FicbookFilterRejection {
  const tags = new Set(work.tags.map(normalizeFicbookValue));
  if (filters.excludeTags.some((tag) => tags.has(normalizeFicbookValue(tag)))) {
    return 'excluded_tag';
  }
  if (filters.includeTags.some((tag) => !tags.has(normalizeFicbookValue(tag)))) {
    return 'required_tag';
  }
  if (filters.sizeCategories.length > 0 && (!work.sizeCategory || !filters.sizeCategories.includes(work.sizeCategory))) {
    return 'size_category';
  }
  return null;
}

export function isFicbookWorkId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,20}$/.test(value);
}
