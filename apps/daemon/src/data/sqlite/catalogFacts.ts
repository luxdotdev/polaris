export const SCHEMA_COLUMNS = ["type", "name", "tbl_name", "rootpage", "sql"];

const PRAGMA_FACTS = new Map(
  Object.entries({
    pragma_table_info: ["cid", "name", "type", "notnull", "dflt_value", "pk"],
    pragma_table_xinfo: ["cid", "name", "type", "notnull", "dflt_value", "pk", "hidden"],
    pragma_index_list: ["seq", "name", "unique", "origin", "partial"],
    pragma_index_info: ["seqno", "cid", "name"],
    pragma_index_xinfo: ["seqno", "cid", "name", "desc", "coll", "key"],
    pragma_foreign_key_list: [
      "id",
      "seq",
      "table",
      "from",
      "to",
      "on_update",
      "on_delete",
      "match",
    ],
  })
);

export function sqlitePragmaFacts(name: string) {
  return PRAGMA_FACTS.get(name);
}

export const sqliteCatalogName = (name: string) =>
  /^(?:sqlite_(?!version$|source_id$)|pragma_)/i.test(name);
