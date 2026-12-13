interface SecurityResponseLike {
  setHeader(name: string, value: string): unknown;
}

interface ExpressRouterFlagsLike {
  caseSensitive?: boolean;
  strict?: boolean;
}

interface ExpressSecurityApplication {
  getHttpAdapter(): {
    getInstance(): {
      disable(setting: string): unknown;
      set?: (setting: string, value: unknown) => unknown;
      router?: ExpressRouterFlagsLike;
      _router?: ExpressRouterFlagsLike;
      use?: (handler: (req: unknown, res: SecurityResponseLike, next: () => void) => void) => unknown;
    };
  };
}

export function configureApiSecurity(app: ExpressSecurityApplication) {
  const instance = app.getHttpAdapter().getInstance();
  instance.set?.("case sensitive routing", true);
  instance.set?.("strict routing", true);
  // Express 5 instantiates `app.router` lazily on the first `use()` call inside Nest's ExpressAdapter
  // before `configureApiSecurity` runs, so propagate routing flags onto the existing router too.
  for (const router of [instance.router, instance._router]) {
    if (router) {
      router.caseSensitive = true;
      router.strict = true;
    }
  }
  instance.disable("x-powered-by");
  if (typeof instance.use === "function") {
    instance.use((_req, res, next) => {
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
      next();
    });
  }
}
