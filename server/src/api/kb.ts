// Knowledge bases ("Archive"): sources, listings, documents and search. See shared/api.ts.
import { Router } from "express";
import { badInput } from "../errors.ts";
import type { Kb } from "../kb/index.ts";

export function kbRouter({ sources, documents }: Kb): Router {
  const router = Router();
  router.get("/sources", async (_req, res) => {
    res.json(await sources.sources());
  });
  router.post("/sources", async (req, res) => {
    res.status(201).json(await sources.register(req.body));
  });
  router.delete("/sources/:id", (req, res) => {
    sources.unregister(req.params.id);
    res.status(204).end();
  });
  router.post("/create", async (req, res) => {
    res.status(201).json(await sources.create(req.body));
  });
  router.get("/search", async (req, res) => {
    res.json(await documents.search(req.query.q ?? "", req.query.source));
  });
  router.get("/:id/entries", async (req, res) => {
    res.json(await documents.entries(req.params.id));
  });
  router.get("/:id/doc", (req, res) => {
    res.json(documents.readDoc(req.params.id, onePath(req.query.path)));
  });
  router.put("/:id/doc", (req, res) => {
    res.json(documents.saveDoc(req.params.id, req.body));
  });
  router.delete("/:id/doc", (req, res) => {
    documents.deleteDoc(req.params.id, onePath(req.query.path));
    res.status(204).end();
  });
  router.post("/:id/move", (req, res) => {
    res.json(documents.move(req.params.id, req.body));
  });
  return router;
}

function onePath(value: unknown): string {
  if (typeof value !== "string") throw badInput("path must be given once");
  return value;
}
