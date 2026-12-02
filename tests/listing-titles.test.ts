import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gemini: vi.fn(),
  groq: vi.fn(),
  openai: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("../lib/ai/providers", () => ({
  geminiChat: mocks.gemini,
  groqChat: mocks.groq,
  openaiChat: mocks.openai,
  geminiTextConfigured: () => true,
  groqConfigured: () => true,
  openaiConfigured: () => true,
}));

import { generateTitleOptions } from "../lib/ai/listingAgent";

const recommended = "Traditional Peacock Design American Diamond Necklace Set";
const product = {
  sku: "ADN508",
  name: "Divisha Necklace",
  categoryName: "American Diamond",
  subcategoryName: "Round Neck Sets",
  styleName: "Traditional",
  colors: ["Peacock Blue", "Bottle Green", "Ruby", "Mint"],
  polishes: ["Gold Tone", "Rose Gold"],
  imageBase64: "test-photo",
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("catalogue title suggestions", () => {
  it("writes ChatGPT-style titles: Multicolour, work style and the set's pieces, with the house name first", async () => {
    mocks.gemini.mockResolvedValue(JSON.stringify({
      observations: { productType: "Necklace Set", visibleWork: ["Victorian", "Pearl"], stoneColours: ["multicolour"], includedPieces: ["necklace", "matching earrings"] },
      titles: [],
    }));
    mocks.openai.mockImplementation(async (args) => {
      if (args.imageBase64) throw new Error("503");
      return JSON.stringify({ titles: [
        "Multicolour Victorian Stone Necklace Set with Matching Earrings",
        "Traditional Multicolour Kundan Pearl Necklace Set for Women",
      ] });
    });
    mocks.groq.mockResolvedValue(JSON.stringify({ titles: ["Bhoomi Victorian Style Multicolour Gemstone Necklace and Earring Set"] }));
    const result = await generateTitleOptions({ sku: "BSKN6023", name: "Bhoomi Necklace", categoryName: "Necklaces", colors: ["Multi"], imageBase64: "photo" });
    expect(result.titles).toEqual([
      "Bhoomi Multicolour Victorian Stone Necklace Set with Matching Earrings",
      "Bhoomi Traditional Multicolour Kundan Pearl Necklace Set for Women",
      "Bhoomi Victorian Style Multicolour Gemstone Necklace and Earring Set",
    ]);
  });

  it("reads the photo first, gives writers the selected classification, and rejects colour, wrong type and long copy", async () => {
    mocks.gemini.mockImplementation(async (args) => {
      expect(args.imageBase64).toBe(product.imageBase64);
      expect(args.user).toContain("Round Neck Sets");
      args.onModel("gemini-test");
      return JSON.stringify({
        observations: { productType: "Necklace Set", motifs: ["Peacock"] },
        titles: [],
      });
    });
    mocks.openai.mockImplementation(async (args) => {
      if (args.imageBase64) throw new Error("503");
      expect(args.user).toContain('"motifs":["Peacock"]');
      expect(args.user).toContain('"style":"Traditional"');
      args.onModel("gpt-test");
      return JSON.stringify({ titles: [
        "Divisha Emerald Green American Diamond Necklace Set",
        "Peacock Blue American Diamond Necklace Set",
        "Traditional Peacock Design Kundan Necklace Set",
        "Traditional Peacock American Diamond Earrings",
        "Gold Tone American Diamond Necklace Set",
        "Traditional Peacock Necklace Set with Matching Earrings",
        recommended,
      ] });
    });
    mocks.groq.mockResolvedValue(JSON.stringify({ titles: [recommended, "Peacock American Diamond Pendant Necklace Set"] }));

    const result = await generateTitleOptions(product);
    // ChatGPT-style: a "with Matching Earrings" title is kept; a single variant colour is not; the shop's
    // girl-name prefix (Divisha, already on the product) leads every title.
    expect(result.titles).toEqual([
      "Divisha Traditional Peacock Necklace Set with Matching Earrings",
      `Divisha ${recommended}`,
      "Divisha Peacock American Diamond Pendant Necklace Set",
    ]);
    expect(result.usedImage).toBe(true);
    expect(result.provider).toContain("Gemini gemini-test (photo) → OpenAI gpt-test");
  });

  it("keeps a valid photo-based title when both writers fail", async () => {
    mocks.gemini.mockRejectedValue(new Error("timed out"));
    mocks.openai.mockImplementation(async (args) => {
      if (!args.imageBase64) throw new Error("429");
      return JSON.stringify({ observations: { productType: "Necklace Set" }, titles: [recommended] });
    });
    mocks.groq.mockRejectedValue(new Error("429"));

    expect(await generateTitleOptions(product)).toMatchObject({ titles: [`Divisha ${recommended}`], usedImage: true });
  });

  it("returns an explicit failure when neither reader can analyse an attached image", async () => {
    mocks.gemini.mockResolvedValue("{}");
    mocks.openai.mockRejectedValue(new Error("timed out"));
    const result = await generateTitleOptions(product);
    expect(result).toMatchObject({ titles: [], usedImage: false });
    expect(result.errors).toContain("The product photo could not be analysed.");
    // The catalogue already says it is a necklace set, so the writers still get a chance (Dec 2026).
  });

  it("labels a suggestion based on catalogue fields only", async () => {
    mocks.openai.mockResolvedValue(JSON.stringify({ titles: ["Traditional American Diamond Necklace Set"] }));
    mocks.groq.mockRejectedValue(new Error("429"));
    const result = await generateTitleOptions({ ...product, imageBase64: undefined });
    expect(result).toMatchObject({ titles: ["Divisha Traditional American Diamond Necklace Set"], usedImage: false });
  });
});

describe("identifying the one item for sale", () => {
  const accessory = { sku: "SUCH1017", name: "SUCH1017", categoryName: "Other Accessories", imageBase64: "model-photo" };

  it("asks for a specific type before showing any titles for an unclassified catch-all product", async () => {
    const result = await generateTitleOptions({ ...accessory, name: "Old AI Necklace Set", imageBase64: undefined });
    expect(result.titles).toEqual([]);
    expect(result.errors[0]).toContain("Product type for titles");
    expect(mocks.gemini).not.toHaveBeenCalled();
    expect(mocks.openai).not.toHaveBeenCalled();
  });

  it("accepts only hair-accessory titles even when both vision models see unrelated jewellery", async () => {
    const wrongReading = JSON.stringify({
      observations: { productType: "Necklace Set with Earrings" },
      titles: ["Traditional Kundan Necklace Set"],
    });
    mocks.gemini.mockResolvedValue(wrongReading);
    mocks.openai.mockImplementation(async (args) => {
      if (args.imageBase64) return wrongReading;
      expect(args.user).toContain('The product being sold is "Hair Accessory"');
      return JSON.stringify({ titles: [
        "Traditional Kundan Hair Choker Necklace Set",
        "Kundan Hair Accessory Earrings",
        "Traditional Kundan Hair Accessory",
        "Traditional Kundan Hair Brooch",
      ] });
    });
    mocks.groq.mockResolvedValue(JSON.stringify({ titles: ["Traditional Kundan Earrings", "Festive Kundan Hair Clip"] }));

    expect(await generateTitleOptions({ ...accessory, titleProductType: "Hair Accessory", keywords: ["Kundan"] })).toMatchObject({
      titles: ["Nashvika Traditional Kundan Hair Accessory", "Nashvika Traditional Kundan Hair Brooch", "Nashvika Festive Kundan Hair Clip"],
      usedImage: false,
    });
  });

  it("uses a saved hair subcategory and filters competing jewellery types", async () => {
    mocks.gemini.mockResolvedValue(JSON.stringify({
      observations: { productType: "Choti" },
      titles: ["Traditional Kundan Choti", "Traditional Kundan Choti Necklace"],
    }));
    mocks.openai.mockRejectedValue(new Error("429"));
    mocks.groq.mockResolvedValue(JSON.stringify({ titles: ["Traditional Kundan Earrings"] }));

    expect(await generateTitleOptions({ ...accessory, subcategoryName: "Choti" })).toMatchObject({
      titles: ["Nashvika Traditional Kundan Choti"],
      usedImage: true,
    });
  });

  it("refuses to infer the product from an ambiguous photo in a generic jewellery category", async () => {
    const ambiguous = JSON.stringify({
      observations: { productType: "Hair Accessory and Earrings" },
      titles: ["Festive Traditional Hair Accessory"],
    });
    mocks.gemini.mockResolvedValue(ambiguous);
    mocks.openai.mockResolvedValue(ambiguous);

    const result = await generateTitleOptions({ ...accessory, categoryName: "Jewellery" });
    expect(result.titles).toEqual([]);
    expect(mocks.groq).not.toHaveBeenCalled();
  });
});
