import { Inject, Injectable, OnApplicationShutdown, OnModuleInit, Optional } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";
import { attachPositionCatalogWriteInvalidation } from "../auth/position-catalog-cache";

const PRISMA_CLIENT_OPTIONS = Symbol("PRISMA_CLIENT_OPTIONS");

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(@Optional() @Inject(PRISMA_CLIENT_OPTIONS) options?: Prisma.PrismaClientOptions) {
    super(options);
    attachPositionCatalogWriteInvalidation(this);
  }

  async onModuleInit() {
    if (process.env.SKIP_DATABASE_CONNECT === "true") {
      return;
    }

    await this.$connect();
  }

  async onApplicationShutdown() {
    // Worker module-destroy hooks drain before application-shutdown hooks.
    await this.$disconnect();
  }
}
