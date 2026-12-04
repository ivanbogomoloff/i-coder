import type { MessageCatalog } from '../translate';
import { chat } from '../messages/chat';
import { editor } from '../messages/editor';
import { libMessages } from '../messages/lib';
import { modules } from '../messages/modules';
import { settings } from '../messages/settings';
import { shell } from '../messages/shell';

export const ru: MessageCatalog = {
  ...shell.ru,
  ...chat.ru,
  ...settings.ru,
  ...editor.ru,
  ...modules.ru,
  ...libMessages.ru,
};
