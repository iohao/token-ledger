import { describe, expect, it } from "bun:test";
import {
  costFor,
  costForProvider,
  generatePluginPricingToml,
  normalizeModel,
  pricingProviders,
  resolveProviderModelPrices,
  validatePricingTemplates,
  validateRelayPricingProviders
} from "../electron/services/pricing";
import type {
  ModelUsageBreakdownDTO,
  PricingTemplateDTO,
  RelayPricingProviderDTO,
  UsageTotalsDTO
} from "../src/dto/dashboard";

function totals(
  inputTokens: number,
  cachedInputTokens: number,
  cacheCreationInputTokens: number,
  outputTokens: number
): UsageTotalsDTO {
  return {
    inputTokens,
    cachedInputTokens,
    cacheCreationInputTokens,
    outputTokens,
    reasoningOutputTokens: 0,
    totalTokens: inputTokens + outputTokens,
    requestCount: 0,
    costUSD: 0.0
  };
}

describe("pricing service", () => {
  it("normalizes models correctly", () => {
    expect(normalizeModel("openai/gpt-5.4-2026-04-01")).toBe("gpt-5.4");
    expect(normalizeModel("openrouter/openai/gpt-5.6-sol")).toBe("gpt-5.6-sol");
    expect(normalizeModel("openai/gpt-6-astra-2026-09-01")).toBe("gpt-6-astra");
    expect(normalizeModel("openai/gpt-6.1-sol-2026-09-29")).toBe("gpt-6.1-sol");
    expect(normalizeModel("openai/gpt-6.1-terra-2026-10-27")).toBe("gpt-6.1-terra");
    expect(normalizeModel("openai/gpt-6.2-sol-2026-11-18")).toBe("gpt-6.2-sol");
    expect(normalizeModel("openrouter/openai/gpt-6.2-terra")).toBe("gpt-6.2-terra");
    expect(normalizeModel("openai/gpt-6-sol-2026-09-22")).toBe("gpt-6-sol");
    expect(normalizeModel("openrouter/openai/gpt-6-luna")).toBe("gpt-6-luna");
    expect(normalizeModel("gpt-5-codex")).toBe("gpt-5.3-codex");
    expect(normalizeModel("gpt-5.2-codex")).toBe("gpt-5.3-codex");
  });

  it("calculates official pricing default", () => {
    const cost = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-5.6-sol"
    );
    // regular input: 800k * 5 = 4.0, cached: 200k * 0.5 = 0.1, output: 100k * 30 = 3.0. Total = 7.1
    expect(Math.abs(cost - 7.1)).toBeLessThan(0.000001);

    const costAstra = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-6-astra"
    );
    // regular input: 800k * 8.0 = 6.4, cached: 200k * 0.8 = 0.16, output: 100k * 48.0 = 4.8. Total = 11.36
    expect(Math.abs(costAstra - 11.36)).toBeLessThan(0.000001);

    const costSol61 = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-6.1-sol"
    );
    // regular input: 800k * 2.0 = 1.6, cached: 200k * 0.1 = 0.02, output: 100k * 10.0 = 1.0. Total = 2.62
    expect(Math.abs(costSol61 - 2.62)).toBeLessThan(0.000001);

    const costTerra61 = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-6.1-terra"
    );
    // regular input: 800k * 1.0 = 0.8, cached: 200k * 0.05 = 0.01, output: 100k * 5.0 = 0.5. Total = 1.31
    expect(Math.abs(costTerra61 - 1.31)).toBeLessThan(0.000001);

    const costSol = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-6-sol"
    );
    // regular input: 800k * 2.0 = 1.6, cached: 200k * 0.2 = 0.04, output: 100k * 10.0 = 1.0. Total = 2.64
    expect(Math.abs(costSol - 2.64)).toBeLessThan(0.000001);

    const costLuna = costFor(
      totals(1_000_000, 200_000, 0, 100_000),
      "openai/gpt-6-luna"
    );
    // regular input: 800k * 0.1 = 0.08, cached: 200k * 0.01 = 0.002, output: 100k * 0.5 = 0.05. Total = 0.132
    expect(Math.abs(costLuna - 0.132)).toBeLessThan(0.000001);
  });

  it.each([
    ["gpt-6.3-astra", [8, 40, 0.4, 10]],
    ["gpt-6.2-astra", [8, 40, 0.4, 10]],
    ["gpt-6.2-sol", [2, 10, 0.1, 2.5]],
    ["gpt-6.2-terra", [1, 5, 0.05, 1.25]]
  ] as const)("includes %s in official pricing with all token rates", (model, prices) => {
    expect(costFor(totals(1_000_000, 0, 0, 0), model)).toBe(prices[0]);
    expect(costFor(totals(0, 0, 0, 1_000_000), model)).toBe(prices[1]);
    expect(costFor(totals(1_000_000, 1_000_000, 0, 0), model)).toBe(prices[2]);
    expect(costFor(totals(1_000_000, 0, 1_000_000, 0), model)).toBe(prices[3]);
    expect(pricingProviders([], 0.14)[0].modelPrices.map((price) => price.model)).toContain(model);
    expect(generatePluginPricingToml([])).toContain(`[models."${model}"]`);
  });

  it("provider pricing falls back to official for missing models", () => {
    const relay: RelayPricingProviderDTO = {
      id: "relay-a",
      name: "Relay A",
      enabled: true,
      rechargeRatioUsdPerRmb: 0.14,
      multiplier: 1.0,
      modelPrices: [
        {
          model: "gpt-5.6-sol",
          rates: {
            inputUsdPerMillion: 10.5,
            outputUsdPerMillion: 63.0,
            cacheReadUsdPerMillion: 1.05,
            cacheCreationUsdPerMillion: 13.125
          }
        }
      ]
    };

    const providers = pricingProviders([relay], 0.14);
    const models: ModelUsageBreakdownDTO[] = [
      {
        model: "gpt-5.6-sol",
        isFallback: false,
        totals: totals(1_000_000, 200_000, 100_000, 100_000)
      },
      {
        model: "gpt-5.4",
        isFallback: false,
        totals: totals(1_000_000, 0, 0, 0)
      }
    ];

    const result = costForProvider(models, providers[1]);
    expect(Math.abs((result.costUsd ?? 0) - 17.6725)).toBeLessThan(0.000001);
    expect(result.fallbackModels).toEqual(["gpt-5.4"]);
  });

  it("provider pricing applies multiplier", () => {
    const relay: RelayPricingProviderDTO = {
      id: "relay-discount",
      name: "Relay Discount",
      enabled: true,
      rechargeRatioUsdPerRmb: 0.14,
      multiplier: 0.15,
      modelPrices: [
        {
          model: "gpt-5.6-sol",
          rates: {
            inputUsdPerMillion: 5.0,
            outputUsdPerMillion: 30.0,
            cacheReadUsdPerMillion: 0.5,
            cacheCreationUsdPerMillion: 6.25
          }
        }
      ]
    };

    const providers = pricingProviders([relay], 0.14);
    const result = costForProvider(
      [
        {
          model: "gpt-5.6-sol",
          isFallback: false,
          totals: totals(1_000_000, 0, 0, 0)
        }
      ],
      providers[1]
    );

    // 1M input tokens at $5.00 * 0.15 multiplier = $0.75
    expect(Math.abs((result.costUsd ?? 0) - 0.75)).toBeLessThan(0.000001);
  });

  it("enabled provider requires a recharge ratio", () => {
    const provider: RelayPricingProviderDTO = {
      id: "legacy",
      name: "Migrated relay",
      enabled: true,
      rechargeRatioUsdPerRmb: null,
      multiplier: 1.0,
      modelPrices: []
    };

    expect(() => validateRelayPricingProviders([provider])).toThrow();
  });

  it("generates plugin pricing toml correctly", () => {
    const relay: RelayPricingProviderDTO = {
      id: "relay-test",
      name: "Relay Test",
      enabled: true,
      rechargeRatioUsdPerRmb: 0.14,
      multiplier: 0.15,
      modelPrices: []
    };

    const toml = generatePluginPricingToml([relay]);
    expect(toml).toContain('[models."gpt-6.1-sol"]');
    expect(toml).toContain('[models."gpt-6.1-terra"]');
    expect(toml).toContain('[models."gpt-5.6-sol"]');
    expect(toml).toContain('input_per_million = "0.7500"');
    expect(toml).toContain('output_per_million = "4.5000"');
    expect(toml).toContain('[models."gpt-6-sol"]');
    expect(toml).toContain('input_per_million = "0.3000"');
    expect(toml).toContain('output_per_million = "1.5000"');
    expect(toml).toContain('[models."gpt-6-luna"]');
    expect(toml).toContain('input_per_million = "0.0150"');
    expect(toml).toContain('output_per_million = "0.0750"');
  });

  it("generates plugin pricing toml with custom model prices", () => {
    const relay: RelayPricingProviderDTO = {
      id: "relay-custom",
      name: "Relay Custom",
      enabled: true,
      rechargeRatioUsdPerRmb: 0.14,
      multiplier: 0.5,
      modelPrices: [
        {
          model: "gpt-5.4",
          rates: {
            inputUsdPerMillion: 2.0,
            outputUsdPerMillion: 10.0,
            cacheReadUsdPerMillion: 0.2,
            cacheCreationUsdPerMillion: 2.0
          }
        }
      ]
    };

    const toml = generatePluginPricingToml([relay]);
    // Custom base $2.0 * 0.5 multiplier = $1.0000
    expect(toml).toContain('[models."gpt-5.4"]');
    expect(toml).toContain('input_per_million = "1.0000"');
    expect(toml).toContain('output_per_million = "5.0000"');
  });

  describe("pricing templates", () => {
    const template: PricingTemplateDTO = {
      id: "tpl-standard",
      name: "Standard Relay Base Rates",
      modelPrices: [
        {
          model: "gpt-5.4",
          rates: {
            inputUsdPerMillion: 2.5,
            outputUsdPerMillion: 12.5,
            cacheReadUsdPerMillion: 0.25,
            cacheCreationUsdPerMillion: 2.5
          }
        }
      ]
    };

    it("resolves model prices from custom template", () => {
      const relay: RelayPricingProviderDTO = {
        id: "relay-tpl",
        name: "Relay with Template",
        enabled: true,
        templateId: "tpl-standard",
        modelPrices: []
      };

      const resolved = resolveProviderModelPrices(relay, [template]);
      expect(resolved).toEqual(template.modelPrices);
      const gpt54 = resolved.find((p) => p.model === "gpt-5.4");
      expect(gpt54?.rates.inputUsdPerMillion).toBe(2.5);
      expect(gpt54?.rates.outputUsdPerMillion).toBe(12.5);
    });

    it("resolves model prices to official when templateId is openai-official", () => {
      const relay: RelayPricingProviderDTO = {
        id: "relay-official-tpl",
        name: "Relay Official",
        enabled: true,
        templateId: "openai-official",
        modelPrices: [
          {
            model: "gpt-5.4",
            rates: {
              inputUsdPerMillion: 99.0,
              outputUsdPerMillion: 99.0,
              cacheReadUsdPerMillion: 99.0,
              cacheCreationUsdPerMillion: 99.0
            }
          }
        ]
      };

      const resolved = resolveProviderModelPrices(relay, [template]);
      const gpt54 = resolved.find((p) => p.model === "gpt-5.4");
      // Even if provider had custom prices in draft, openai-official template forces official base
      expect(gpt54?.rates.inputUsdPerMillion).toBe(2.5);
    });

    it("retains provider model prices when templateId is null or missing", () => {
      const relay: RelayPricingProviderDTO = {
        id: "relay-custom-indep",
        name: "Relay Independent",
        enabled: true,
        templateId: null,
        modelPrices: [
          {
            model: "gpt-5.4",
            rates: {
              inputUsdPerMillion: 3.3,
              outputUsdPerMillion: 15.0,
              cacheReadUsdPerMillion: 0.33,
              cacheCreationUsdPerMillion: 3.3
            }
          }
        ]
      };

      const resolved = resolveProviderModelPrices(relay, [template]);
      const gpt54 = resolved.find((p) => p.model === "gpt-5.4");
      expect(gpt54?.rates.inputUsdPerMillion).toBe(3.3);
    });

    it("calculates provider cost using referenced template", () => {
      const relay: RelayPricingProviderDTO = {
        id: "relay-tpl-cost",
        name: "Relay Tpl Cost",
        enabled: true,
        rechargeRatioUsdPerRmb: 0.14,
        multiplier: 2.0,
        templateId: "tpl-standard",
        modelPrices: []
      };

      const providers = pricingProviders([relay], 0.14, [template]);
      const result = costForProvider(
        [
          {
            model: "gpt-5.4",
            isFallback: false,
            totals: totals(1_000_000, 0, 0, 0)
          }
        ],
        providers[1]
      );

      // Base $2.5 * 2.0 multiplier = $5.00
      expect(Math.abs((result.costUsd ?? 0) - 5.0)).toBeLessThan(0.000001);
    });

    it("generates plugin pricing toml using template rates", () => {
      const relay: RelayPricingProviderDTO = {
        id: "relay-tpl-plugin",
        name: "Relay Plugin",
        enabled: true,
        rechargeRatioUsdPerRmb: 0.14,
        multiplier: 0.5,
        templateId: "tpl-standard",
        modelPrices: []
      };

      const toml = generatePluginPricingToml([relay], [template]);
      // Template base $2.5 * 0.5 multiplier = $1.2500
      expect(toml).toContain('[models."gpt-5.4"]');
      expect(toml).toContain('input_per_million = "1.2500"');
      expect(toml).toContain('output_per_million = "6.2500"');
    });

    it("validates templates correctly", () => {
      expect(() =>
        validatePricingTemplates([
          { id: "1", name: "T1", modelPrices: [] },
          { id: "1", name: "T2", modelPrices: [] }
        ])
      ).toThrow("pricing template id must be unique");

      expect(() =>
        validatePricingTemplates([
          { id: "1", name: "Common", modelPrices: [] },
          { id: "2", name: "common", modelPrices: [] }
        ])
      ).toThrow("pricing template name must be unique");

      expect(() =>
        validatePricingTemplates([{ id: "1", name: "  ", modelPrices: [] }])
      ).toThrow("pricing template name is required");

      expect(() =>
        validatePricingTemplates([
          {
            id: "1",
            name: "Negative",
            modelPrices: [
              {
                model: "gpt-5.4",
                rates: {
                  inputUsdPerMillion: -1,
                  outputUsdPerMillion: 1,
                  cacheReadUsdPerMillion: 0,
                  cacheCreationUsdPerMillion: 0
                }
              }
            ]
          }
        ])
      ).toThrow("non-negative");
    });
  });
});
