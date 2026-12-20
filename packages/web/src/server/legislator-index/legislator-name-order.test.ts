import { describe, expect, it } from 'vitest';
import { compareLegislatorsByName, type NameOrderFields } from './legislator-name-order.js';

function person(displayName: string, familyName: string | null, slug?: string): NameOrderFields {
  return {
    displayName,
    familyName,
    slug: slug ?? displayName.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'),
  };
}

function orderedNames(people: readonly NameOrderFields[]): readonly string[] {
  return people.toSorted(compareLegislatorsByName).map((entry) => entry.displayName);
}

describe('compareLegislatorsByName', () => {
  it('orders mixed-case particles case-insensitively: Deery < DeLaney < DeVon', () => {
    expect(
      orderedNames([
        person('Vernon Smith DeVon', 'DeVon'),
        person('Ed DeLaney', 'DeLaney'),
        person('Jim Deery', 'Deery'),
      ]),
    ).toEqual(['Jim Deery', 'Ed DeLaney', 'Vernon Smith DeVon']);
  });

  it('files compound surnames under their first word and VanNatter under V', () => {
    expect(
      orderedNames([
        person('Heath VanNatter', 'VanNatter'),
        person('Victoria Garcia Wilburn', 'Garcia Wilburn'),
        person('Ann Vermilion', 'Vermilion'),
        person('Jake Teshka', 'Teshka'),
        person('Bob Wilburn', 'Wilburn'),
        person('Mike Gardner', 'Gardner'),
      ]),
    ).toEqual([
      'Victoria Garcia Wilburn',
      'Mike Gardner',
      'Jake Teshka',
      'Heath VanNatter',
      'Ann Vermilion',
      'Bob Wilburn',
    ]);
  });

  it("puts O'Brien under O, before Oliver; and a hyphenated surname after its first part", () => {
    expect(
      orderedNames([
        person('Sam Oliver', 'Oliver'),
        person("Tim O'Brien", "O'Brien"),
        person('Martin Goss', 'Goss'),
        person('Ann Goss-Reaves', 'Goss-Reaves'),
      ]),
    ).toEqual(['Martin Goss', 'Ann Goss-Reaves', "Tim O'Brien", 'Sam Oliver']);
  });

  it('does not sort by the generational suffix in the display name', () => {
    expect(
      orderedNames([person('Rudy Yakym III', 'Yakym'), person('Todd Young', 'Young')]),
    ).toEqual(['Rudy Yakym III', 'Todd Young']);
  });

  it('falls back to the display name when the family name is null', () => {
    expect(
      orderedNames([
        person('Carol Brown', 'Brown'),
        person('Aaron Zed', null),
        person('Zed Allen', 'Allen'),
      ]),
    ).toEqual(['Aaron Zed', 'Zed Allen', 'Carol Brown']);
  });

  it('treats accents as equal at base sensitivity, then breaks ties by display name, then slug', () => {
    const andre = person('André Carson', 'Carson', 'andre-carson');
    const andreUnaccented = person('Andre Carson', 'Carson', 'andre-carson-2');
    const bob = person('Bob Carson', 'carson', 'bob-carson');
    expect(compareLegislatorsByName(andre, bob)).toBeLessThan(0);
    // Equal under the collator; the code-unit tie-break is still total.
    expect(compareLegislatorsByName(andreUnaccented, andre)).toBeLessThan(0);
    const twinA = person('Pat Lee', 'Lee', 'pat-lee');
    const twinB = person('Pat Lee', 'Lee', 'pat-lee-2');
    expect(compareLegislatorsByName(twinA, twinB)).toBeLessThan(0);
    expect(compareLegislatorsByName(twinB, twinA)).toBeGreaterThan(0);
    expect(compareLegislatorsByName(twinA, twinA)).toBe(0);
  });

  it('gives the same order for any input order', () => {
    const people = [
      person('Heath VanNatter', 'VanNatter'),
      person('Jim Deery', 'Deery'),
      person('Ed DeLaney', 'DeLaney'),
      person("Tim O'Brien", "O'Brien"),
      person('Pat Lee', 'Lee', 'pat-lee-2'),
      person('Pat Lee', 'Lee', 'pat-lee'),
    ];
    const expected = people.toSorted(compareLegislatorsByName);
    expect(people.toReversed().toSorted(compareLegislatorsByName)).toEqual(expected);
    expect(
      [people[3], people[0], people[5], people[1], people[4], people[2]]
        .filter((entry): entry is NameOrderFields => entry !== undefined)
        .toSorted(compareLegislatorsByName),
    ).toEqual(expected);
  });
});
