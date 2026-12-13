interface SecurityResponseLike {
  setHeader(name: string, value: string): unknown;
}

interface ExpressSecurityApplication {
  getHttpAdapter(): {
    getInstance(): {
      disable(setting: string): unknown;
      set?: (setting: string, value: unknown) => unknown;
      use?: (handler: (req: unknown, res: SecurityResponseLike, next: () => void) => void) => unknown;
    };
  };
}

export function configureApiSecurity(app: ExpressSecurityApplication) {
  const instance = app.getHttpAdapter().getInstance();
  instance.set?.("case sensitive routing", true);
  instance.set?.("strict routing", true);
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
