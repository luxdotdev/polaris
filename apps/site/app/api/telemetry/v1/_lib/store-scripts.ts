import {
  INSTALLATION_POW_DIFFICULTY_BITS,
  MAX_REGISTRATION_POW_DIFFICULTY_BITS,
} from "@polaris/telemetry/identity";

export const registrationWindowDays = 30;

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
local expiry = (math.floor(tonumber(redis.call('TIME')[1]) / 60) + 2) * 60
for i = 1, 2 do
  if redis.call('INCR', KEYS[i]) == 1 then redis.call('EXPIREAT', KEYS[i], expiry) end
end
return 1
`;

// Dated buckets become evictable at UTC midnight; scores preserve renewal order within each bucket.
const registrationWindow = `
local dayMs = 86400000
local window = ${registrationWindowDays}
local function bucket(base, days)
  if days[3] then return base .. ':' .. (days[3] + window) end
  return base
end
`;

const eviction = `
local function firstActive(key, min)
  return redis.call('ZRANGEBYSCORE', key, min, '+inf', 'WITHSCORES', 'LIMIT', 0, 1)
end
local function oldestEvictable(never, confirmed, min, day)
  local entries = firstActive(never, min)
  if entries[1] then return never, entries[1] end
  entries = firstActive(confirmed, min)
  local key, oldest, expiry = confirmed, entries[1], tonumber(entries[2]) or math.huge
  for deadline = day - window + 1, day do
    local candidate = confirmed .. ':' .. deadline
    entries = firstActive(candidate, min)
    local score = tonumber(entries[2])
    if score and (score < expiry or (score == expiry and entries[1] < oldest)) then
      key, oldest, expiry = candidate, entries[1], score
    end
  end
  return key, oldest
end
local function pruneExpired(key, now)
  local expired = redis.call('ZRANGEBYSCORE', key, '-inf', now, 'LIMIT', 0, 128)
  if #expired > 0 then redis.call('ZREM', key, unpack(expired)) end
end
`;

// Registration history stores only counts by UTC hour, with a fixed UTC expiry.
export const REGISTER = `${counters}${registrationWindow}${eviction}
if redis.call('EXISTS', KEYS[1]) == 1 then return 'existing' end
if full(KEYS[3], ARGV[3]) or full(KEYS[4], ARGV[4]) then return 'limited' end

local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local min = '(' .. now
local hour = tonumber(ARGV[7])
local recent = tonumber(redis.call('GET', KEYS[3]) or '0')
local yesterday = redis.call('HGETALL', KEYS[6])
for i = 1, #yesterday, 2 do
  if tonumber(yesterday[i]) >= hour then recent = recent + tonumber(yesterday[i+1]) end
end
local required = ${INSTALLATION_POW_DIFFICULTY_BITS}
local cap = ${MAX_REGISTRATION_POW_DIFFICULTY_BITS}
local threshold = 8
while recent >= threshold and required < cap do
  required = math.min(required + 2, cap)
  threshold = threshold * 2
end
if tonumber(ARGV[6]) < required then return required end

if redis.call('ZCOUNT', KEYS[2], min, '+inf') >= tonumber(ARGV[5]) then
  local evictFrom, oldest = oldestEvictable(KEYS[7], KEYS[8], min, tonumber(ARGV[9]))
  if not oldest then
    oldest = firstActive(KEYS[2], min)[1]
    local pin = redis.call('GET', ARGV[11] .. oldest)
    evictFrom = pin and bucket(KEYS[8], cjson.decode(pin)[3])
  end
  if evictFrom then redis.call('ZREM', evictFrom, oldest) end
  redis.call('ZREM', KEYS[2], oldest)
  redis.call('DEL', ARGV[11] .. oldest)
end

pruneExpired(KEYS[2], now)
pruneExpired(KEYS[7], now)
pruneExpired(KEYS[8], now)
redis.call('INCR', KEYS[3])
redis.call('INCR', KEYS[4])
redis.call('HINCRBY', KEYS[5], ARGV[7], 1)
for i = 3, 5 do redis.call('PEXPIREAT', KEYS[i], ARGV[8]) end
redis.call('ZADD', KEYS[2], ARGV[1], ARGV[10])
redis.call('ZADD', KEYS[7], ARGV[1], ARGV[10])
redis.call('SET', KEYS[1], ARGV[2], 'PXAT', ARGV[1])
return 'new'
`;

const hasPin = `
local function matchingPin(key, expected)
  local value = redis.call('GET', key)
  if not value then return nil end
  local pin = cjson.decode(value)
  if pin[1] == tonumber(expected) then return pin end
  return nil
end
`;

export const RESERVE = `${counters}${hasPin}
if not matchingPin(KEYS[2], ARGV[3]) then return 'not_registered' end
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

export const FINISH = `${counters}${hasPin}${registrationWindow}
if redis.call('GET', KEYS[1]) ~= 'p:' .. ARGV[1] then return 0 end
if ARGV[2] == '0' then
  refund(KEYS[6])
  if KEYS[7] then refund(KEYS[7]) end
  redis.call('DEL', KEYS[1])
  return 1
end
redis.call('SET', KEYS[1], 'c:' .. ARGV[1], 'KEEPTTL')
if ARGV[4] == '' then return 1 end
local pin = matchingPin(KEYS[2], ARGV[3])
if not pin then return 1 end

local id = ARGV[5]
local reportDay = tonumber(ARGV[6])
local days = { reportDay }
local expiry = math.max(tonumber(ARGV[4]), tonumber(redis.call('ZSCORE', KEYS[3], id) or '0'))
local renewalDay = math.floor(expiry / dayMs) - window
local firstDay = renewalDay - window + 1
for _, prior in ipairs(pin[3]) do
  if prior ~= reportDay and prior >= firstDay then table.insert(days, prior) end
end
table.sort(days, function(a, b) return a > b end)
days[4] = nil
local priorKey = #pin[3] == 0 and KEYS[4] or bucket(KEYS[5], pin[3])
local nextKey = bucket(KEYS[5], days)
if priorKey ~= nextKey then redis.call('ZREM', priorKey, id) end
redis.call('ZADD', KEYS[3], expiry, id)
redis.call('ZADD', nextKey, expiry, id)
-- The last possible renewal in a dated bucket is the day before its protection deadline.
if days[3] then redis.call('PEXPIREAT', nextKey, (days[3] + 2 * window) * dayMs) end
pin[3] = days
redis.call('SET', KEYS[2], cjson.encode(pin), 'PXAT', expiry)
return 1
`;

export const CLAIM_PROFILE = `${counters}${hasPin}
if not matchingPin(KEYS[2], ARGV[2]) then return 'not_registered' end
local expiry = tonumber(redis.call('ZSCORE', KEYS[3], ARGV[5]) or '0')
if expiry <= tonumber(ARGV[3]) then return 'not_registered' end
local prior = redis.call('GET', KEYS[1])
if prior == ARGV[1] then return 'allowed' end
if prior then return 'conflict' end
if full(KEYS[4], ARGV[4]) then return 'limited' end
spend(KEYS[4], 172800)
redis.call('SET', KEYS[1], ARGV[1], 'EX', 86400)
return 'allowed'
`;
