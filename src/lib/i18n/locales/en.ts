import type { MessageCatalog } from '../translate';
import { chat } from '../messages/chat';
import { editor } from '../messages/editor';
import { libMessages } from '../messages/lib';
import { modules } from '../messages/modules';
import { settings } from '../messages/settings';
import { shell } from '../messages/shell';

export const en: MessageCatalog = {
  ...shell.en,
  ...chat.en,
  ...settings.en,
  ...editor.en,
  ...modules.en,
  ...libMessages.en,
};
