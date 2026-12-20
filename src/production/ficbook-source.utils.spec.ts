import {
  ficbookSearchInputSchema,
  getFicbookFilterRejection,
  getFicbookSizeCategory,
  normalizeFicbookValue,
  type FicbookWork,
} from './ficbook-source.utils';

const work: FicbookWork = {
  id: '123',
  title: 'A story',
  url: 'https://ficbook.net/readfic/123',
  author: 'Author',
  fandoms: [],
  pairings: null,
  size: 'Мини',
  sizeCategory: 'Мини',
  tags: ['Драма', 'Инцест'],
  genre: null,
  rating: null,
  status: null,
};

describe('Ficbook source filters', () => {
  it('normalizes case, repeated whitespace and Unicode compatibility forms', () => {
    expect(normalizeFicbookValue('  ИНЦЕСТ   ')).toBe('инцест');
    expect(normalizeFicbookValue('Ｍｉｎｉ')).toBe('mini');
  });

  it('rejects a work when any excluded tag is present', () => {
    expect(getFicbookFilterRejection(work, {
      sizeCategories: [],
      includeTags: [],
      excludeTags: ['инцест'],
    })).toBe('excluded_tag');
  });

  it('matches excluded tags as complete tags rather than substrings', () => {
    expect(getFicbookFilterRejection({ ...work, tags: ['Без инцеста'] }, {
      sizeCategories: [],
      includeTags: [],
      excludeTags: ['инцест'],
    })).toBeNull();
  });

  it('requires every included tag', () => {
    expect(getFicbookFilterRejection(work, {
      sizeCategories: [],
      includeTags: ['драма', 'романтика'],
      excludeTags: [],
    })).toBe('required_tag');
    expect(getFicbookFilterRejection(work, {
      sizeCategories: [],
      includeTags: ['драма', 'инцест'],
      excludeTags: [],
    })).toBeNull();
  });

  it('applies size categories after tag filters', () => {
    expect(getFicbookFilterRejection(work, {
      sizeCategories: ['Макси'],
      includeTags: [],
      excludeTags: [],
    })).toBe('size_category');
    expect(getFicbookSizeCategory('Планируется мини')).toBe('Мини');
    expect(getFicbookSizeCategory('75 страниц')).toBe('Макси');
  });

  it('validates search limits and normalizes user filter input', () => {
    const parsed = ficbookSearchInputSchema.parse({
      query: '  test query  ',
      limit: '5',
      excludeTags: [' инцест '],
    });
    expect(parsed.query).toBe('test query');
    expect(parsed.limit).toBe(5);
    expect(parsed.excludeTags).toEqual(['инцест']);
    expect(() => ficbookSearchInputSchema.parse({ query: 'x', limit: 50 })).toThrow();
  });
});
