/**
 * 基于 react-router-dom 的轻量路由封装，提供统一的 Link、导航 Hook 与按需加载组件辅助。
 */
import {
  Suspense,
  forwardRef,
  lazy,
  useCallback,
  useMemo,
  type ComponentPropsWithoutRef,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  Link as RouterLink,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams as useRouterSearchParams,
  type To,
} from "react-router-dom";

export { useParams };

export interface LinkProps extends Omit<
  ComponentPropsWithoutRef<typeof RouterLink>,
  "to" | "prefetch"
> {
  href?: To;
  to?: To;
  prefetch?: boolean;
  scroll?: boolean;
}

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, to, prefetch: _prefetch, scroll: _scroll, ...rest },
  ref,
) {
  return <RouterLink ref={ref} to={to ?? href ?? "/"} {...rest} />;
});

export default Link;

export function usePathname(): string {
  return useLocation().pathname;
}

export function useSearchParams(): URLSearchParams {
  const [params] = useRouterSearchParams();
  return params;
}

export function useRouter() {
  const navigate = useNavigate();
  const push = useCallback(
    (href: string, options?: { scroll?: boolean }) => {
      void navigate(href);
      if (options?.scroll !== false && typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
    },
    [navigate],
  );
  const replace = useCallback(
    (href: string, options?: { scroll?: boolean }) => {
      void navigate(href, { replace: true });
      if (options?.scroll === true && typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
    },
    [navigate],
  );
  const back = useCallback(() => {
    void navigate(-1);
  }, [navigate]);
  const refresh = useCallback(() => {
    void navigate(0);
  }, [navigate]);

  return useMemo(() => ({ push, replace, back, refresh }), [push, replace, back, refresh]);
}

type LazyLoader<P> = () => Promise<{ default: ComponentType<P> } | ComponentType<P>>;

export function lazyComponent<P extends object>(
  loader: LazyLoader<P>,
  options?: { loading?: () => ReactNode; ssr?: boolean },
): ComponentType<P> {
  const Lazy = lazy(async () => {
    const mod = await loader();
    return typeof mod === "function" ? { default: mod } : mod;
  });
  function Wrapped(props: P) {
    const fallback = options?.loading ? options.loading() : null;
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  Wrapped.displayName = "LazyComponent";
  return Wrapped;
}
