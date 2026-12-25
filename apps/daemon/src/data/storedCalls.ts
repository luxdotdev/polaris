/** The calls in MySQL text that can only be of a stored or loadable function. */
import { foldMysql } from "./mysqlCatalogFacts.ts";
import { closing, isIdentifier, symbol, word } from "./readShape.ts";
import type { ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

/**
 * The functions MySQL 8.4 has built in. One missing here only hides or refuses more; one
 * that only a later version has can be a stored function's name in 8.4.
 */
const BUILT_IN = (
  "abs acos adddate addtime aes_decrypt aes_encrypt any_value ascii asin atan atan2 avg " +
  "benchmark bin bin_to_uuid bit_and bit_count bit_length bit_or bit_xor cast ceil ceiling " +
  "char_length character_length charset coalesce coercibility collation compress concat " +
  "concat_ws connection_id conv convert_tz cos cot count crc32 curdate current_role curtime " +
  "date date_add date_format date_sub datediff day dayname dayofmonth dayofweek dayofyear " +
  "degrees elt exp export_set extract extractvalue field find_in_set floor format format_bytes " +
  "format_pico_time found_rows from_base64 from_days from_unixtime geomcollection " +
  "geometrycollection get_format get_lock greatest group_concat gtid_subset gtid_subtract hex " +
  "hour icu_version ifnull inet6_aton inet6_ntoa inet_aton inet_ntoa instr is_free_lock is_ipv4 " +
  "is_ipv4_compat is_ipv4_mapped is_ipv6 is_used_lock is_uuid isnull json_array " +
  "json_array_append json_array_insert json_arrayagg json_contains json_contains_path " +
  "json_depth json_extract json_insert json_keys json_length json_merge json_merge_patch " +
  "json_merge_preserve json_object json_objectagg json_overlaps json_pretty json_quote " +
  "json_remove json_replace json_schema_valid json_schema_validation_report json_search " +
  "json_set json_storage_free json_storage_size json_type json_unquote json_valid json_value " +
  "last_day last_insert_id lcase least length linestring ln load_file locate log log10 log2 " +
  "lower lpad ltrim make_set makedate maketime master_pos_wait max mbrcontains mbrcoveredby " +
  "mbrcovers mbrdisjoint mbrequals mbrintersects mbroverlaps mbrtouches mbrwithin md5 " +
  "microsecond mid min minute month monthname multilinestring multipoint multipolygon " +
  "name_const now nullif oct octet_length ord period_add period_diff pi point polygon position " +
  "pow power ps_current_thread_id ps_thread_id quarter quote radians rand random_bytes " +
  "regexp_instr regexp_like regexp_replace regexp_substr release_all_locks release_lock reverse " +
  "roles_graphml round row_count rpad rtrim sec_to_time second session_user sha1 sha2 sign sin " +
  "sleep soundex source_pos_wait space sqrt st_area st_asbinary st_asgeojson st_astext st_aswkb " +
  "st_aswkt st_buffer st_buffer_strategy st_centroid st_collect st_contains st_convexhull " +
  "st_crosses st_difference st_dimension st_disjoint st_distance st_distance_sphere st_endpoint " +
  "st_envelope st_equals st_exteriorring st_frechetdistance st_geohash st_geomcollfromtext " +
  "st_geomcollfromtxt st_geomcollfromwkb st_geometrycollectionfromtext " +
  "st_geometrycollectionfromwkb st_geometryfromtext st_geometryfromwkb st_geometryn " +
  "st_geometrytype st_geomfromgeojson st_geomfromtext st_geomfromwkb st_hausdorffdistance " +
  "st_interiorringn st_intersection st_intersects st_isclosed st_isempty st_issimple st_isvalid " +
  "st_latfromgeohash st_latitude st_length st_linefromtext st_linefromwkb " +
  "st_lineinterpolatepoint st_lineinterpolatepoints st_linestringfromtext st_linestringfromwkb " +
  "st_longfromgeohash st_longitude st_makeenvelope st_mlinefromtext st_mlinefromwkb " +
  "st_mpointfromtext st_mpointfromwkb st_mpolyfromtext st_mpolyfromwkb " +
  "st_multilinestringfromtext st_multilinestringfromwkb st_multipointfromtext " +
  "st_multipointfromwkb st_multipolygonfromtext st_multipolygonfromwkb st_numgeometries " +
  "st_numinteriorrings st_numpoints st_overlaps st_pointatdistance st_pointfromgeohash " +
  "st_pointfromtext st_pointfromwkb st_pointn st_polyfromtext st_polyfromwkb st_polygonfromtext " +
  "st_polygonfromwkb st_simplify st_srid st_startpoint st_swapxy st_symdifference st_touches " +
  "st_transform st_union st_validate st_within st_x st_y statement_digest statement_digest_text " +
  "std stddev stddev_pop stddev_samp str_to_date strcmp subdate substr substring " +
  "substring_index subtime sum sysdate system_user tan time time_format time_to_sec timediff " +
  "timestamp timestampadd timestampdiff to_base64 to_days to_seconds trim truncate ucase " +
  "uncompress uncompressed_length unhex unix_timestamp updatexml upper user uuid uuid_short " +
  "uuid_to_bin validate_password_strength var_pop var_samp variance version " +
  "wait_for_executed_gtid_set wait_until_sql_thread_after_gtids week weekday weekofyear " +
  "weight_string year yearweek"
).split(" ");

/** The words MySQL 8.4 reserves (`information_schema.KEYWORDS`): no unquoted call may use one. */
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
  "int8 integer intersect interval into io_after_gtids io_before_gtids is iterate join " +
  "json_table key keys kill lag last_value lateral lead leading leave left like limit linear " +
  "lines load localtime localtimestamp lock long longblob longtext loop low_priority match " +
  "maxvalue mediumblob mediumint mediumtext middleint minute_microsecond minute_second mod " +
  "modifies natural no_write_to_binlog not nth_value ntile null numeric of on optimize " +
  "optimizer_costs option optionally or order out outer outfile over partition percent_rank " +
  "precision primary procedure purge qualify range rank read read_write reads real recursive " +
  "references regexp release rename repeat replace require resignal restrict return revoke " +
  "right rlike row row_number rows schema schemas second_microsecond select sensitive separator " +
  "set show signal smallint spatial specific sql sql_big_result sql_calc_found_rows " +
  "sql_small_result sqlexception sqlstate sqlwarning ssl starting stored straight_join system " +
  "table tablesample terminated then tinyblob tinyint tinytext to trailing trigger true undo " +
  "union unique unlock unsigned update usage use using utc_date utc_time utc_timestamp values " +
  "varbinary varchar varcharacter varying virtual when where while window with write xor " +
  "year_month zerofill"
).split(" ");

/** Other words a bracket follows: types, and the syntax of a statement or an expression. */
const SYNTAX =
  "against any bit columns datetime do enum escape nchar nvarchar some text until".split(" ");

const NOT_STORED = new Set([...BUILT_IN, ...RESERVED, ...SYNTAX]);

export const routineKey = (schema: string, name: string) => foldMysql(`${schema}\0${name}`);

/** `c(a, b) AS (`: a CTE's own column list. */
const namesColumns = (tokens: Tokens, i: number) => {
  const close = closing(tokens, i + 1);

  return word(tokens[close + 1], "as") && symbol(tokens[close + 2], "(");
};

/**
 * The stored functions a text calls, by `routineKey`; one without a schema is in `schema`. MySQL's
 * own text of a view quotes a stored function's name and never a built-in's. In a function's body,
 * which a person wrote, any call that isn't a built-in's counts.
 */
export const storedCalls = (tokens: Tokens, schema: string, writer: "server" | "person") =>
  tokens.flatMap((token, i) => {
    if (!isIdentifier(token) || !symbol(tokens[i + 1], "(")) return [];

    // A procedure, not a function.
    if (word(tokens[symbol(tokens[i - 1], ".") ? i - 3 : i - 1], "call")) return [];

    if (symbol(tokens[i - 1], "."))
      return [routineKey(tokens[i - 2]?.lower ?? schema, token.lower)];

    // In a FROM clause it is an alias with columns; after INTO, a table with them.
    if (token.clause === "from" || word(tokens[i - 1], "into") || namesColumns(tokens, i))
      return [];

    const known = token.kind === "word" && (writer === "server" || NOT_STORED.has(token.lower));

    return known ? [] : [routineKey(schema, token.lower)];
  });
