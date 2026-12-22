import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export const SERVICES_SEED = [
  {
    id: 1,
    name: "Service 1",
    description: "Core Service 1 Enquiries",
    mandatoryProviderIds: [1],
    poolProviderIds: [2, 3, 4],
    requiredProviders: 3,
  },
  {
    id: 2,
    name: "Service 2",
    description: "Core Service 2 Enquiries",
    mandatoryProviderIds: [5],
    poolProviderIds: [6, 7, 8],
    requiredProviders: 3,
  },
  {
    id: 3,
    name: "Service 3",
    description: "Cross-Network Service 3 Enquiries",
    mandatoryProviderIds: [1, 4],
    poolProviderIds: [2, 3, 5, 6, 7, 8],
    requiredProviders: 3,
  },
];

export const PROVIDERS_SEED = [
  { id: 1, name: "Provider 1", email: "provider1@prowider.local", services: [1, 3] },
  { id: 2, name: "Provider 2", email: "provider2@prowider.local", services: [1, 3] },
  { id: 3, name: "Provider 3", email: "provider3@prowider.local", services: [1, 3] },
  { id: 4, name: "Provider 4", email: "provider4@prowider.local", services: [1, 3] },
  { id: 5, name: "Provider 5", email: "provider5@prowider.local", services: [2, 3] },
  { id: 6, name: "Provider 6", email: "provider6@prowider.local", services: [2, 3] },
  { id: 7, name: "Provider 7", email: "provider7@prowider.local", services: [2, 3] },
  { id: 8, name: "Provider 8", email: "provider8@prowider.local", services: [2, 3] },
];

export async function seedDatabase(client: PrismaClient = prisma) {
  for (const svc of SERVICES_SEED) {
    await client.service.upsert({
      where: { id: svc.id },
      update: {
        name: svc.name,
        description: svc.description,
        mandatoryProviderIds: svc.mandatoryProviderIds,
        poolProviderIds: svc.poolProviderIds,
        requiredProviders: svc.requiredProviders,
      },
      create: {
        id: svc.id,
        name: svc.name,
        description: svc.description,
        mandatoryProviderIds: svc.mandatoryProviderIds,
        poolProviderIds: svc.poolProviderIds,
        requiredProviders: svc.requiredProviders,
      },
    });

    await client.serviceAllocationState.upsert({
      where: { serviceId: svc.id },
      update: {},
      create: {
        serviceId: svc.id,
        lastPoolProviderId: null,
        version: 0,
      },
    });
  }

  for (const p of PROVIDERS_SEED) {
    await client.provider.upsert({
      where: { id: p.id },
      update: {
        name: p.name,
        email: p.email,
      },
      create: {
        id: p.id,
        name: p.name,
        email: p.email,
        monthlyQuota: 10,
        remainingQuota: 10,
        isActive: true,
        subscriptionStatus: "ACTIVE",
        simulateEmailFail: false,
      },
    });

    for (const serviceId of p.services) {
      await client.providerService.upsert({
        where: {
          providerId_serviceId: {
            providerId: p.id,
            serviceId,
          },
        },
        update: {},
        create: {
          providerId: p.id,
          serviceId,
        },
      });
    }
  }
}

async function main() {
  await seedDatabase(prisma);
  console.log("Seeded 3 services, allocation states, and 8 providers.");
}

if (require.main === module) {
  main()
    .then(async () => {
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error("Seed failed:", err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
