/** The calls in MySQL text that can only be of a stored or loadable function. */
import type { LexicalMode } from "./guard.ts";
import { foldMysql } from "./mysqlCatalogFacts.ts";
import { closing, isIdentifier, symbol, word } from "./readShape.ts";
import type { ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

/**
 * The functions every MySQL from 8.0.11 to 9.7 has built in. `selectClauses.slow.test.ts` asks a server
 * about each name listed here: a stored function of that name must be out of an unquoted call's reach.
 */
const BUILT_IN = (
  "abs acos adddate addtime aes_decrypt aes_encrypt any_value ascii asin atan atan2 avg " +
  "benchmark bin bin_to_uuid bit_and bit_count bit_length bit_or bit_xor cast ceil ceiling " +
  "char_length character_length charset coalesce coercibility collation compress concat " +
  "concat_ws connection_id conv convert_tz cos cot count crc32 curdate current_role curtime " +
  "date date_add date_format date_sub datediff day dayname dayofmonth dayofweek dayofyear " +
  "degrees elt exp export_set extract extractvalue field find_in_set floor format found_rows " +
  "from_base64 from_days from_unixtime geomcollection geometrycollection get_format get_lock " +
  "greatest group_concat gtid_subset gtid_subtract hex hour icu_version ifnull inet6_aton " +
  "inet6_ntoa inet_aton inet_ntoa instr is_free_lock is_ipv4 is_ipv4_compat is_ipv4_mapped " +
  "is_ipv6 is_used_lock is_uuid isnull json_array json_array_append json_array_insert " +
  "json_arrayagg json_contains json_contains_path json_depth json_extract json_insert json_keys " +
  "json_length json_merge json_merge_patch json_merge_preserve json_object json_objectagg " +
  "json_pretty json_quote json_remove json_replace json_search json_set json_storage_free " +
  "json_storage_size json_type json_unquote json_valid last_day last_insert_id lcase least " +
  "length linestring ln load_file locate log log10 log2 lower lpad ltrim make_set makedate " +
  "maketime master_pos_wait max mbrcontains mbrcoveredby mbrcovers mbrdisjoint mbrequals " +
  "mbrintersects mbroverlaps mbrtouches mbrwithin microsecond mid min minute month monthname " +
  "multilinestring multipoint multipolygon name_const now nullif oct octet_length ord " +
  "period_add period_diff pi point polygon position pow power quarter quote radians rand " +
  "random_bytes regexp_instr regexp_like regexp_replace regexp_substr release_all_locks " +
  "release_lock reverse roles_graphml round row_count rpad rtrim sec_to_time second " +
  "session_user sha2 sign sin sleep soundex space sqrt st_area st_asbinary st_asgeojson " +
  "st_astext st_aswkb st_aswkt st_buffer st_buffer_strategy st_centroid st_contains " +
  "st_convexhull st_crosses st_difference st_dimension st_disjoint st_distance " +
  "st_distance_sphere st_endpoint st_envelope st_equals st_exteriorring st_geohash " +
  "st_geomcollfromtext st_geomcollfromtxt st_geomcollfromwkb st_geometrycollectionfromtext " +
  "st_geometrycollectionfromwkb st_geometryfromtext st_geometryfromwkb st_geometryn " +
  "st_geometrytype st_geomfromgeojson st_geomfromtext st_geomfromwkb st_interiorringn " +
  "st_intersection st_intersects st_isclosed st_isempty st_issimple st_isvalid " +
  "st_latfromgeohash st_length st_linefromtext st_linefromwkb st_linestringfromtext " +
  "st_linestringfromwkb st_longfromgeohash st_makeenvelope st_mlinefromtext st_mlinefromwkb " +
  "st_mpointfromtext st_mpointfromwkb st_mpolyfromtext st_mpolyfromwkb " +
  "st_multilinestringfromtext st_multilinestringfromwkb st_multipointfromtext " +
  "st_multipointfromwkb st_multipolygonfromtext st_multipolygonfromwkb st_numgeometries " +
  "st_numinteriorring st_numinteriorrings st_numpoints st_overlaps st_pointfromgeohash " +
  "st_pointfromtext st_pointfromwkb st_pointn st_polyfromtext st_polyfromwkb st_polygonfromtext " +
  "st_polygonfromwkb st_simplify st_srid st_startpoint st_swapxy st_symdifference st_touches " +
  "st_union st_validate st_within st_x st_y statement_digest statement_digest_text std stddev " +
  "stddev_pop stddev_samp str_to_date strcmp subdate substr substring substring_index subtime " +
  "sum sysdate system_user tan time time_format time_to_sec timediff timestamp timestampadd " +
  "timestampdiff to_base64 to_days to_seconds trim truncate ucase uncompress " +
  "uncompressed_length unhex unix_timestamp updatexml upper user uuid uuid_short uuid_to_bin " +
  "validate_password_strength var_pop var_samp variance version wait_for_executed_gtid_set week " +
  "weekday weekofyear weight_string year yearweek"
).split(" ");

/** The words all of them reserve (`information_schema.KEYWORDS`): no unquoted call may use one. */
const RESERVED = (
  "accessible add all alter analyze and as asc asensitive before between bigint binary blob " +
  "both by call cascade case change char character check collate column condition constraint " +
  "continue convert create cross cube cume_dist current_date current_time current_timestamp " +
  "current_user cursor database databases day_hour day_microsecond day_minute day_second dec " +
  "decimal declare default delayed delete dense_rank desc describe deterministic distinct " +
  "distinctrow div double drop dual each else elseif empty enclosed escaped except exists exit " +
  "explain false fetch first_value float float4 float8 for force foreign from fulltext function " +
  "generated get grant group grouping groups having high_priority hour_microsecond hour_minute " +
  "hour_second if ignore in index infile inner inout insensitive insert int int1 int2 int3 int4 " +
  "int8 integer interval into io_after_gtids io_before_gtids is iterate join json_table key " +
  "keys kill lag last_value lead leading leave left like limit linear lines load localtime " +
  "localtimestamp lock long longblob longtext loop low_priority match maxvalue mediumblob " +
  "mediumint mediumtext middleint minute_microsecond minute_second mod modifies natural " +
  "no_write_to_binlog not nth_value ntile null numeric of on optimize optimizer_costs option " +
  "optionally or order out outer outfile over partition percent_rank precision primary " +
  "procedure purge range rank read read_write reads real recursive references regexp release " +
  "rename repeat replace require resignal restrict return revoke right rlike row row_number " +
  "rows schema schemas second_microsecond select sensitive separator set show signal smallint " +
  "spatial specific sql sql_big_result sql_calc_found_rows sql_small_result sqlexception " +
  "sqlstate sqlwarning ssl starting stored straight_join system table terminated then tinyblob " +
  "tinyint tinytext to trailing trigger true undo union unique unlock unsigned update usage use " +
  "using utc_date utc_time utc_timestamp values varbinary varchar varcharacter varying virtual " +
  "when where while window with write xor year_month zerofill"
).split(" ");

/** Other words a bracket follows: types, and the syntax of a statement or an expression. */
const SYNTAX = (
  "against any begin bit columns datetime do enum escape fixed nchar nvarchar rollup some " +
  "sql_buffer_result sql_no_cache text until value"
).split(" ");

const ALWAYS = new Set([...BUILT_IN, ...RESERVED, ...SYNTAX]);

/** Names only some versions have: from the first number, and before the second. */
const VERSIONS: ReadonlyArray<
  readonly [from: number, before: number, names: ReadonlyArray<string>]
> = [
  [
    80_031,
    Infinity,
    (
      "format_bytes format_pico_time intersect json_overlaps json_schema_valid " +
      "json_schema_validation_report json_value lateral ps_current_thread_id ps_thread_id " +
      "source_pos_wait st_collect st_frechetdistance st_hausdorffdistance st_latitude " +
      "st_lineinterpolatepoint st_lineinterpolatepoints st_longitude st_pointatdistance " +
      "st_transform"
    ).split(" "),
  ],
  [80_011, 80_400, ["wait_until_sql_thread_after_gtids"]],
  // MySQL 9 moved these to a component, which may not be installed.
  [80_011, 90_000, ["md5", "sha", "sha1"]],
  [80_400, Infinity, ["bernoulli", "qualify", "tablesample"]],
  [
    90_000,
    Infinity,
    "from_vector string_to_vector to_vector vector vector_dim vector_to_string".split(" "),
  ],
  [90_700, Infinity, "current_role_in current_user_in etag json_duality_object sets".split(" ")],
];

/** The names no stored function can take from an unquoted call, for a version or for any. */
export const notStored = (version = 0): ReadonlySet<string> =>
  new Set([
    ...ALWAYS,
    ...VERSIONS.flatMap(([from, before, names]) =>
      from <= version && version < before ? names : []
    ),
  ]);

/** Built-ins only where the bracket follows at once, unless the SQL mode has IGNORE_SPACE. */
const CLOSE_BRACKET = new Set(
  (
    "adddate bit_and bit_or bit_xor cast count curdate curtime date_add date_sub extract " +
    "group_concat json_arrayagg json_duality_object json_objectagg max mid min now position " +
    "session_user st_collect std stddev stddev_pop stddev_samp subdate substr substring sum " +
    "sysdate system_user trim var_pop var_samp variance"
  ).split(" ")
);

export const routineKey = (schema: string, name: string) => foldMysql(`${schema}\0${name}`);

/** `c(a, b) AS (`: a CTE's own column list. */
const namesColumns = (tokens: Tokens, i: number) => {
  const close = closing(tokens, i + 1);

  return word(tokens[close + 1], "as") && symbol(tokens[close + 2], "(");
};

/** Whether the name at `i` is a derived table's; a FROM clause may hold calls too. */
const aliasesQuery = (tokens: Tokens, i: number) =>
  tokens[i]!.clause === "from" && symbol(tokens[word(tokens[i - 1], "as") ? i - 2 : i - 1], ")");

/**
 * The stored functions a text calls, by `routineKey`; one without a schema is in `schema`. MySQL's
 * own text of a view quotes a stored function's name and never a built-in's. In a function's body,
 * which a person wrote, any call that isn't a built-in's counts.
 */
export const storedCalls = (
  tokens: Tokens,
  schema: string,
  writer: "server" | "person",
  mode: LexicalMode
) => {
  const names = notStored(mode.version);
  const spaced = mode.sqlMode?.split(",").includes("IGNORE_SPACE") === true;

  const isBuiltIn = (token: ReadToken, open: ReadToken) =>
    token.kind === "word" &&
    (writer === "server" ||
      (names.has(token.lower) &&
        (spaced || open.start === token.end || !CLOSE_BRACKET.has(token.lower))));

  return tokens.flatMap((token, i) => {
    if (!isIdentifier(token) || !symbol(tokens[i + 1], "(")) return [];

    // A procedure, not a function.
    if (word(tokens[symbol(tokens[i - 1], ".") ? i - 3 : i - 1], "call")) return [];

    if (symbol(tokens[i - 1], "."))
      return [routineKey(tokens[i - 2]?.lower ?? schema, token.lower)];

    // `(SELECT …) AS d(a)` names columns, as `INSERT INTO t(a)` and a CTE's own list do.
    if (
      aliasesQuery(tokens, i) ||
      word(tokens[i - 1], "into") ||
      namesColumns(tokens, i) ||
      isBuiltIn(token, tokens[i + 1]!)
    )
      return [];

    return [routineKey(schema, token.lower)];
  });
};
