import {
  INSTALLATION_POW_DIFFICULTY_BITS,
  MAX_REGISTRATION_POW_DIFFICULTY_BITS,
} from "@polaris/telemetry/identity";

const counters = `
local function full(key, limit)
  return tonumber(redis.call('GET', key) or '0') >= tonumber(limit)
end
local function spend(key, ttl)
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('EXPIRE', key, ttl) end
  return count
end
local function refund(key)
  if full(key, 1) then redis.call('DECR', key) end
end
`;

export const ADMIT = `${counters}
if full(KEYS[1], ARGV[1]) or full(KEYS[2], ARGV[2]) then return 0 end
spend(KEYS[1], 120)
spend(KEYS[2], 120)
return 1
`;

// The registration history stores timestamps and per-day ordinals, never Installation IDs.
export const REGISTER = `${counters}
if redis.call('EXISTS', KEYS[1]) == 1 then return 'existing' end
if full(KEYS[3], ARGV[3]) or full(KEYS[4], ARGV[4]) then return 'limited' end

local since = '(' .. ARGV[8]
local today = redis.call('ZCARD', KEYS[5])
local recent = today + redis.call('ZCOUNT', KEYS[6], since, '+inf')
local required = ${INSTALLATION_POW_DIFFICULTY_BITS}
local cap = ${MAX_REGISTRATION_POW_DIFFICULTY_BITS}
local threshold = 8
while recent >= threshold and required < cap do
  required = math.min(required + 2, cap)
  threshold = threshold * 2
end
if tonumber(ARGV[6]) < required then return required end

local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local toEvict = redis.call('ZCARD', KEYS[2]) - tonumber(ARGV[5]) + 1
if toEvict > 0 then
  local oldest = redis.call('ZPOPMIN', KEYS[2], toEvict)
  for i = 1, #oldest, 2 do redis.call('DEL', oldest[i]) end
end

local ordinal = spend(KEYS[3], 172800)
spend(KEYS[4], 172800)
redis.call('ZADD', KEYS[5], ARGV[7], ordinal)
if today == 0 then redis.call('EXPIRE', KEYS[5], 172800) end
redis.call('ZADD', KEYS[2], ARGV[1], KEYS[1])
redis.call('SET', KEYS[1], ARGV[2], 'PXAT', ARGV[1])
return 'new'
`;

const hasPin = `
local function pinMatches(key, expected)
  local pin = redis.call('GET', key)
  return pin and cjson.decode(pin).registeredAt == tonumber(expected)
end
`;

export const RESERVE = `${counters}${hasPin}
if not pinMatches(KEYS[2], ARGV[3]) then return 'not_registered' end
local prior = redis.call('GET', KEYS[1])
if prior == 'p:' .. ARGV[1] then return 'pending' end
if prior == 'c:' .. ARGV[1] then return 'committed' end
if prior then return 'conflict' end
if full(KEYS[3], ARGV[4]) then return 'limited' end
if KEYS[4] and full(KEYS[4], ARGV[5]) then return 'daily_limit' end
spend(KEYS[3], 120)
if KEYS[4] then spend(KEYS[4], 172800) end
redis.call('SET', KEYS[1], 'p:' .. ARGV[1], 'EX', ARGV[2])
return 'new'
`;

export const FINISH = `${counters}${hasPin}
if redis.call('GET', KEYS[1]) ~= 'p:' .. ARGV[1] then return 0 end
if ARGV[2] == '0' then
  refund(KEYS[4])
  if KEYS[5] then refund(KEYS[5]) end
  redis.call('DEL', KEYS[1])
  return 1
end
redis.call('SET', KEYS[1], 'c:' .. ARGV[1], 'KEEPTTL')
if ARGV[4] ~= '' and pinMatches(KEYS[2], ARGV[3]) then
  local prior = tonumber(redis.call('ZSCORE', KEYS[3], KEYS[2]) or '0')
  if prior < tonumber(ARGV[4]) then
    redis.call('ZADD', KEYS[3], ARGV[4], KEYS[2])
    redis.call('PEXPIREAT', KEYS[2], ARGV[4])
  end
end
return 1
`;

export const CLAIM_PROFILE = `${counters}${hasPin}
if not pinMatches(KEYS[2], ARGV[2]) then return 'not_registered' end
local expiry = tonumber(redis.call('ZSCORE', KEYS[3], KEYS[2]) or '0')
if expiry <= tonumber(ARGV[3]) then return 'not_registered' end
local prior = redis.call('GET', KEYS[1])
if prior == ARGV[1] then return 'allowed' end
if prior then return 'conflict' end
if full(KEYS[4], ARGV[4]) then return 'limited' end
spend(KEYS[4], 172800)
redis.call('SET', KEYS[1], ARGV[1], 'EX', 86400)
return 'allowed'
`;
