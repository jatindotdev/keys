import { describe, expect, it } from 'vitest';

import { TAG_ICON_IDS } from '@/core/tags';

import { TAG_ICONS } from './tag-icons';

describe('tag icons', () => {
  it('the CLI’s icon ids are the chooser’s, in its order', () => {
    expect([...TAG_ICONS.keys()]).toEqual(TAG_ICON_IDS);
  });
});
