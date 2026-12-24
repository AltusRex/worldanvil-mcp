/**
 * Unit tests for worldanvil_list_articles (no real API calls).
 *
 * Covers the fix for the uncategorized-only bug:
 * - no category sends no category field, so the API returns the whole world
 * - the handler pages through the 100-item cap and merges results
 * - category scopes accept id, slug or title and include subcategories by default
 */

import { describe, it, expect, vi } from "vitest";
import { WorldAnvilClient } from "../src/api-client.js";
import { handleToolCall } from "../src/handlers.js";

function decode(response) {
  expect(response.isError).toBeFalsy();
  return JSON.parse(response.content[0].text);
}

const makeArticle = (n) => ({ id: `article-${n}`, title: `Article ${n}` });

describe("WorldAnvilClient.listArticles request body", () => {
  it("omits category when none is given", async () => {
    const client = new WorldAnvilClient({ authToken: "test-token" });
    client.request = vi.fn(async () => ({ success: true, entities: [] }));

    await client.listArticles("world-1");

    const [endpoint, method, body] = client.request.mock.calls[0];
    expect(endpoint).toBe("/world/articles?id=world-1");
    expect(method).toBe("POST");
    expect(body).toEqual({ limit: "50", offset: "0" });
    expect("category" in body).toBe(false);
  });

  it("sends a category id as { id } when a string is given", async () => {
    const client = new WorldAnvilClient({ authToken: "test-token" });
    client.request = vi.fn(async () => ({ success: true, entities: [] }));

    await client.listArticles("world-1", { category: "cat-1", limit: 25, offset: 5 });

    const [, , body] = client.request.mock.calls[0];
    expect(body).toEqual({
      limit: "25",
      offset: "5",
      category: { id: "cat-1" },
    });
  });

  it("passes an object category through unchanged", async () => {
    const client = new WorldAnvilClient({ authToken: "test-token" });
    client.request = vi.fn(async () => ({ success: true, entities: [] }));

    await client.listArticles("world-1", { category: { id: "-1" } });

    const [, , body] = client.request.mock.calls[0];
    expect(body.category).toEqual({ id: "-1" });
  });

  it("omits category when it is null", async () => {
    const client = new WorldAnvilClient({ authToken: "test-token" });
    client.request = vi.fn(async () => ({ success: true, entities: [] }));

    await client.listArticles("world-1", { category: null });

    const [, , body] = client.request.mock.calls[0];
    expect("category" in body).toBe(false);
  });
});

describe("worldanvil_list_articles handler", () => {
  it("returns every article across pages when no category is given", async () => {
    const pages = [Array.from({ length: 100 }, (_, i) => makeArticle(i)), Array.from({ length: 42 }, (_, i) => makeArticle(100 + i))];
    const client = {
      listArticles: vi.fn(async (worldId, options) => {
        const offset = Number(options.offset);
        const limit = Number(options.limit);
        const all = pages.flat().slice(offset, offset + limit);
        return { success: true, entities: all };
      }),
    };

    const res = decode(
      await handleToolCall("worldanvil_list_articles", { world_id: "world-1" }, client),
    );

    expect(res.count).toBe(142);
    expect(res.entities).toHaveLength(142);
    expect(res.entities[0].id).toBe("article-0");
    expect(res.entities[141].id).toBe("article-141");
    expect(client.listArticles).toHaveBeenCalledTimes(2);
    expect(client.listArticles.mock.calls[0][1]).toEqual({ offset: 0, limit: 100 });
    expect(client.listArticles.mock.calls[1][1]).toEqual({ offset: 100, limit: 100 });
  });

  it("respects limit and offset without overlap", async () => {
    const all = Array.from({ length: 142 }, (_, i) => makeArticle(i));
    const client = {
      listArticles: vi.fn(async (worldId, options) => {
        const offset = Number(options.offset);
        const limit = Number(options.limit);
        return { success: true, entities: all.slice(offset, offset + limit) };
      }),
    };

    const first = decode(
      await handleToolCall("worldanvil_list_articles", { world_id: "world-1", limit: 5 }, client),
    );
    const tail = decode(
      await handleToolCall(
        "worldanvil_list_articles",
        { world_id: "world-1", limit: 5, offset: 140 },
        client,
      ),
    );

    expect(first.count).toBe(5);
    expect(first.entities.map((e) => e.id)).toEqual(["article-0", "article-1", "article-2", "article-3", "article-4"]);
    expect(tail.count).toBe(2);
    expect(tail.entities.map((e) => e.id)).toEqual(["article-140", "article-141"]);
  });

  it("deduplicates articles returned by more than one category", async () => {
    const client = {
      listCategories: vi.fn(async () => ({
        success: true,
        entities: [
          { id: "cat-root", title: "Root", slug: "root-category" },
          { id: "cat-child", title: "Child", slug: "child-category" },
        ],
      })),
      getCategory: vi.fn(async (id) => ({
        id,
        children: id === "cat-root" ? [{ id: "cat-child" }] : [],
      })),
      listArticles: vi.fn(async (worldId, options) => ({
        success: true,
        entities:
          options.category.id === "cat-root"
            ? [makeArticle(1), makeArticle(2)]
            : [makeArticle(2), makeArticle(3)],
      })),
    };

    const res = decode(
      await handleToolCall(
        "worldanvil_list_articles",
        { world_id: "world-1", category: "cat-root" },
        client,
      ),
    );

    expect(res.entities.map((e) => e.id)).toEqual(["article-1", "article-2", "article-3"]);
  });

  describe("category scopes", () => {
    const categories = [
      { id: "cat-loc", title: "Locations", slug: "locations-category" },
      { id: "cat-settle", title: "Settlements", slug: "settlements-category" },
      { id: "cat-islands", title: "Islands", slug: "islands-category" },
      { id: "cat-magic", title: "Magic", slug: "magic-category" },
    ];
    const children = {
      "cat-loc": [{ id: "cat-settle" }, { id: "cat-islands" }],
      "cat-settle": [],
      "cat-islands": [],
    };
    const articlesByCat = {
      "cat-loc": [makeArticle(1), makeArticle(2)],
      "cat-settle": [makeArticle(3)],
      "cat-islands": [makeArticle(4)],
      "cat-magic": [makeArticle(5)],
    };

    function makeClient() {
      return {
        listCategories: vi.fn(async () => ({ success: true, entities: categories })),
        getCategory: vi.fn(async (id) => ({ id, children: children[id] || [] })),
        listArticles: vi.fn(async (worldId, options) => ({
          success: true,
          entities: articlesByCat[options.category.id] || [],
        })),
      };
    }

    it("resolves a category title and includes subcategories by default", async () => {
      const client = makeClient();

      const res = decode(
        await handleToolCall(
          "worldanvil_list_articles",
          { world_id: "world-1", category: "Locations" },
          client,
        ),
      );

      expect(res.category.id).toBe("cat-loc");
      expect(res.category.title).toBe("Locations");
      expect(res.category.include_subcategories).toBe(true);
      expect(res.category.category_ids).toEqual(["cat-loc", "cat-settle", "cat-islands"]);
      expect(res.count).toBe(4);
      expect(res.total_in_scope).toBe(4);
      expect(client.listArticles.mock.calls.map((c) => c[1].category.id)).toEqual([
        "cat-loc",
        "cat-settle",
        "cat-islands",
      ]);
    });

    it("resolves a category slug and id", async () => {
      const bySlug = decode(
        await handleToolCall(
          "worldanvil_list_articles",
          { world_id: "world-1", category: "magic-category" },
          makeClient(),
        ),
      );
      expect(bySlug.category.id).toBe("cat-magic");
      expect(bySlug.count).toBe(1);

      const byId = decode(
        await handleToolCall(
          "worldanvil_list_articles",
          { world_id: "world-1", category: "cat-magic" },
          makeClient(),
        ),
      );
      expect(byId.category.id).toBe("cat-magic");
    });

    it("returns only direct articles when include_subcategories is false", async () => {
      const client = makeClient();

      const res = decode(
        await handleToolCall(
          "worldanvil_list_articles",
          { world_id: "world-1", category: "Locations", include_subcategories: false },
          client,
        ),
      );

      expect(res.category.category_ids).toEqual(["cat-loc"]);
      expect(res.count).toBe(2);
      expect(client.getCategory).not.toHaveBeenCalled();
      expect(client.listArticles).toHaveBeenCalledTimes(1);
    });

    it("applies limit and offset after collecting the category scope", async () => {
      const res = decode(
        await handleToolCall(
          "worldanvil_list_articles",
          { world_id: "world-1", category: "Locations", limit: 2, offset: 1 },
          makeClient(),
        ),
      );

      expect(res.total_in_scope).toBe(4);
      expect(res.count).toBe(2);
      expect(res.entities.map((e) => e.id)).toEqual(["article-2", "article-3"]);
    });

    it("returns an error listing categories when none match", async () => {
      const res = await handleToolCall(
        "worldanvil_list_articles",
        { world_id: "world-1", category: "Nonexistent" },
        makeClient(),
      );

      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain('Category "Nonexistent" not found');
      expect(res.content[0].text).toContain("Locations (locations-category, cat-loc)");
    });

    it("reports ambiguous partial names", async () => {
      const res = await handleToolCall(
        "worldanvil_list_articles",
        { world_id: "world-1", category: "cat" },
        makeClient(),
      );

      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("ambiguous");
    });
  });
});
