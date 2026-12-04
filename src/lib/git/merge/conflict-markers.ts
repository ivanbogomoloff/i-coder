/**
 * Validates merge-conflict marker structure after an edit_file apply.
 * Used before writing the file so a broken or unresolved conflict is rejected.
 */

export type MarkerValidation = {
  isValid: boolean;
  error: string | null;
};

type MarkerState = 'CLEAN' | 'EXPECT_DIVIDER' | 'EXPECT_END';

function startsWithMarker(line: string, marker: '<<<<<<<' | '=======' | '>>>>>>>' | '|||||||'): boolean {
  return line.startsWith(marker);
}

/** Count lines that begin with the standard conflict start marker. */
export function countConflictStartMarkers(text: string): number {
  let n = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (startsWithMarker(raw, '<<<<<<<')) n += 1;
  }
  return n;
}

/** True when a REPLACE body still contains git conflict markers. */
export function replaceContainsConflictMarkers(replace: string): boolean {
  for (const raw of replace.split(/\r?\n/)) {
    if (
      startsWithMarker(raw, '<<<<<<<') ||
      startsWithMarker(raw, '=======') ||
      startsWithMarker(raw, '>>>>>>>')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * State machine for <<<<<<< / ======= / >>>>>>> nesting.
 * ||||||| is allowed only between start and divider (diff3).
 */
export function validateGitMarkers(fileContent: string): MarkerValidation {
  const lines = fileContent.split(/\r?\n/);
  let state: MarkerState = 'CLEAN';
  let lineNum = 0;

  for (const line of lines) {
    lineNum += 1;

    if (startsWithMarker(line, '<<<<<<<')) {
      if (state !== 'CLEAN') {
        return {
          isValid: false,
          error: `Критическая ошибка: Обнаружен вложенный или неполный маркер начала конфликта на строке ${lineNum}`,
        };
      }
      state = 'EXPECT_DIVIDER';
      continue;
    }

    if (startsWithMarker(line, '|||||||')) {
      if (state !== 'EXPECT_DIVIDER') {
        return {
          isValid: false,
          error: `Критическая ошибка: Маркер base '|||||||' появился в неверном месте на строке ${lineNum}`,
        };
      }
      continue;
    }

    if (startsWithMarker(line, '=======')) {
      if (state !== 'EXPECT_DIVIDER') {
        return {
          isValid: false,
          error: `Критическая ошибка: Маркер-разделитель '=======' появился в неверном месте на строке ${lineNum}`,
        };
      }
      state = 'EXPECT_END';
      continue;
    }

    if (startsWithMarker(line, '>>>>>>>')) {
      if (state !== 'EXPECT_END') {
        return {
          isValid: false,
          error: `Критическая ошибка: Закрывающий маркер '>>>>>>>' появился без пары на строке ${lineNum}`,
        };
      }
      state = 'CLEAN';
    }
  }

  if (state !== 'CLEAN') {
    return {
      isValid: false,
      error:
        'Критическая ошибка: Файл закончился, но один из конфликтов остался неоткрытым или незакрытым!',
    };
  }

  return { isValid: true, error: null };
}

/**
 * Full post-edit check for conflict resolution:
 * structure must be valid, REPLACE must be clean, and start-marker count must drop.
 * Skips when neither before nor after contains a conflict start marker.
 */
export function validateConflictEdit(opts: {
  before: string;
  after: string;
  replaceBodies: string[];
}): MarkerValidation {
  const beforeStarts = countConflictStartMarkers(opts.before);
  const afterStarts = countConflictStartMarkers(opts.after);
  if (beforeStarts === 0 && afterStarts === 0) {
    return { isValid: true, error: null };
  }

  for (const body of opts.replaceBodies) {
    if (replaceContainsConflictMarkers(body)) {
      return {
        isValid: false,
        error:
          'Критическая ошибка: Блок REPLACE содержит маркеры конфликта (<<<<<<<, ======= или >>>>>>>). ' +
          'REPLACE должен содержать только чистый итоговый код без маркеров Git.',
      };
    }
  }

  const structure = validateGitMarkers(opts.after);
  if (!structure.isValid) return structure;

  if (afterStarts >= beforeStarts && beforeStarts > 0) {
    return {
      isValid: false,
      error:
        'Критическая ошибка: Конфликт не разрешён — число маркеров <<<<<<< в файле не уменьшилось. ' +
        'Удали маркеры текущего блока и оставь только итоговый код.',
    };
  }

  return { isValid: true, error: null };
}
