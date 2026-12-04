/** Files that, together with a Symfony package, mean this is a Symfony app. */
export const SYMFONY_MARKERS = [
  'bin/console',
  'config/services.yaml',
  'symfony.lock',
  'src/Kernel.php',
  'config/bundles.php',
] as const;

/** Files that, together with laravel/framework, mean this is a Laravel app. */
export const LARAVEL_MARKERS = ['artisan', 'bootstrap/app.php'] as const;

export type PhpDetect = {
  /** Root composer.json exists, so the search index may include vendor. */
  composer: boolean;
  symfony: boolean;
  laravel: boolean;
};

export const EMPTY_PHP_DETECT: PhpDetect = { composer: false, symfony: false, laravel: false };

export function composerPackages(text: string | null): { symfony: boolean; laravel: boolean } {
  if (!text) return { symfony: false, laravel: false };
  return {
    symfony: text.includes('"symfony/framework-bundle"') || text.includes('"symfony/flex"'),
    laravel: text.includes('"laravel/framework"'),
  };
}

/**
 * Symfony and Laravel need both the Composer package and a framework file.
 * A single component such as symfony/console is not an application.
 */
export function detectPhpProject(input: {
  hasComposer: boolean;
  composerText: string | null;
  present: ReadonlySet<string>;
}): PhpDetect {
  const packages = composerPackages(input.composerText);
  return {
    composer: input.hasComposer,
    symfony: packages.symfony && SYMFONY_MARKERS.some((path) => input.present.has(path)),
    laravel: packages.laravel && LARAVEL_MARKERS.some((path) => input.present.has(path)),
  };
}

export type FrameworkFlags = { symfony: boolean; laravel: boolean };

/** Toast text for frameworks that look present but are still switched off. Null when nothing to say. */
export function frameworkNoticeText(detected: PhpDetect, enabled: FrameworkFlags): string | null {
  const names: string[] = [];
  if (detected.symfony && !enabled.symfony) names.push('Symfony');
  if (detected.laravel && !enabled.laravel) names.push('Laravel');
  if (names.length === 0) return null;
  if (names.length === 2) return 'Ваш проект похож на Symfony и Laravel';
  return `Ваш проект похож на ${names[0]}`;
}
