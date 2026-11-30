declare module "animejs" {
  interface AnimeParams {
    targets: unknown;
    [key: string]: unknown;
  }
  interface AnimeInstance {
    play(): void;
    pause(): void;
    restart(): void;
  }
  function anime(params: AnimeParams): AnimeInstance;
  namespace anime {
    function remove(targets: unknown): void;
    function stagger(value: number, options?: Record<string, unknown>): unknown;
  }
  export default anime;
}
