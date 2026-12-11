package seedbridge;

import java.lang.reflect.Array;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.atomic.AtomicReferenceArray;

/** Generates the terrain of one dimension, in memory only. Nothing is loaded into the world or saved. */
final class Dimension {
    /** Marks columns without fluid. */
    static final short NONE = Short.MIN_VALUE;
    private static final int MAX_CHUNKS = 6000;
    private static final int MAX_SHAPES = 600;

    final String id;
    final int minY, height, seaLevel;
    final boolean hasCeiling;
    final List<String> biomes = new ArrayList<>();
    private final Map<Object, Integer> biomeIndex = new ConcurrentHashMap<>();

    private final Names names;
    private final Blocks blocks;
    private final Object level, generator, randomState, context;
    private final List<Object> statuses;
    private final int beforeBiomes;
    /** Minecraft's own steps from the biomes to the finished surface. */
    private final List<Step> steps = new ArrayList<>();

    private final Constructor<?> newProtoChunk, newChunkPos;
    private final Object noUpgrade, containerFactory;
    private final Method createCache, setStatus, getSections, getPos, chunkBiome, levelBiome, baseColumn;
    private final Class<?> initializer;
    private final Field columnBlocks, columnMinY;
    private final Class<?> holderType;
    private final Field holderPos, holderFutures, holderAllowed, holderStarted;
    private final Method resultOf, biomeName;
    private final sun.misc.Unsafe unsafe;
    /** Stands in for chunks so far away that they do not matter. */
    private final Object emptyHolder;

    private final class Step {
        final Object step;
        final Method apply;
        final int radius;
        /** Up to this distance, the biomes of neighbours matter. */
        final int biomeRadius;

        Step(String name, Object step) throws ReflectiveOperationException {
            this.step = step;
            apply = names.method(step.getClass(), 3, "apply");
            Object dependencies = names.method(step.getClass(), 0, "directDependencies").invoke(step);
            radius = Math.max(0, (int) names.method(dependencies.getClass(), 0, "size").invoke(dependencies) - 1);
            biomeRadius = name.equals("biomes") ? 0 : Math.min(1, radius);
        }
    }

    /** Whether the generator is Minecraft's own. */
    final boolean isNoise;
    /** Null if the generator is not Minecraft's own, or fast enough as it is. */
    private final Estimate estimate;
    /** Null unless the generator is that of Big Globe. */
    private final BigGlobe bigGlobe;
    /** What Minecraft knows about old chunks in its save files, by region. */
    private Map<Long, Object> oldChunks;

    /** Columns of chunks, see `encode`. */
    private final Map<Long, CompletableFuture<short[][]>> chunks = lru(MAX_CHUNKS);
    /** Chunks that have at least their biomes. */
    private final Map<Long, CompletableFuture<Object>> shapes = lru(MAX_SHAPES);

    private static <V> Map<Long, V> lru(int limit) {
        return new LinkedHashMap<>(256, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<Long, V> eldest) {
                return size() > limit;
            }
        };
    }

    Dimension(Names names, Blocks blocks, Object level) throws ReflectiveOperationException {
        this.names = names;
        this.blocks = blocks;
        this.level = level;
        Class<?> levelType = names.type("server.level.ServerLevel");
        Object key = names.method(levelType, 0, "dimension").invoke(level);
        id = names.method(key.getClass(), 0, "identifier", "location").invoke(key).toString();
        minY = (int) names.method(levelType, 0, "getMinY", "getMinBuildHeight").invoke(level);
        height = (int) names.method(levelType, 0, "getHeight").invoke(level);
        Object type = names.method(levelType, 0, "dimensionType").invoke(level);
        hasCeiling = (boolean) names.method(type.getClass(), 0, "hasCeiling").invoke(type);

        Class<?> sourceType = names.type("server.level.ServerChunkCache");
        Object source = names.method(levelType, 0, "getChunkSource").invoke(level);
        generator = names.method(sourceType, 0, "getGenerator").invoke(source);
        randomState = names.method(sourceType, 0, "randomState").invoke(source);
        Object chunkMap = names.field(sourceType, "chunkMap").get(source);
        context = names.field(names.type("server.level.ChunkMap"), "worldGenContext").get(chunkMap);
        Class<?> generatorType = names.type("world.level.chunk.ChunkGenerator");
        seaLevel = (int) names.method(generatorType, 0, "getSeaLevel").invoke(generator);
        baseColumn = names.method(generatorType, 4, "getBaseColumn");

        Class<?> protoChunk = names.type("world.level.chunk.ProtoChunk");
        newProtoChunk = Names.constructor(protoChunk, 5);
        newChunkPos = names.type("world.level.ChunkPos").getConstructor(int.class, int.class);
        noUpgrade = names.field(names.type("world.level.chunk.UpgradeData"), "EMPTY").get(null);
        containerFactory = findContainerFactory(newProtoChunk.getParameterTypes()[3], levelType);
        getSections = names.method(protoChunk, 0, "getSections");
        getPos = names.method(protoChunk, 0, "getPos");
        chunkBiome = names.method(protoChunk, 3, "getNoiseBiome");
        levelBiome = names.method(levelType, 3, "getUncachedNoiseBiome");
        setStatus = names.method(protoChunk, 1, "setPersistedStatus");
        Class<?> section = names.type("world.level.chunk.LevelChunkSection");
        Fast.sectionBlock = names.method(section, 3, "getBlockState");
        Fast.sectionEmpty = names.method(section, 0, "hasOnlyAir");
        Class<?> column = names.type("world.level.NoiseColumn");
        columnBlocks = names.field(column, "column");
        columnMinY = names.field(column, "minY");

        createCache = names.method(names.type("util.StaticCache2D"), 4, "create");
        initializer = createCache.getParameterTypes()[3];
        holderType = names.type("server.level.ChunkHolder");
        holderPos = names.field(names.type("server.level.GenerationChunkHolder"), "pos");
        holderFutures = names.field(holderType, "futures");
        holderAllowed = names.field(holderType, "highestAllowedStatus");
        holderStarted = names.field(holderType, "startedWork");
        resultOf = names.method(names.type("server.level.ChunkResult"), 1, "of");
        biomeName = names.method(names.type("core.Holder"), 0, "getRegisteredName");
        Field theUnsafe = sun.misc.Unsafe.class.getDeclaredField("theUnsafe");
        theUnsafe.setAccessible(true);
        unsafe = (sun.misc.Unsafe) theUnsafe.get(null);

        Class<?> statusType = names.type("world.level.chunk.status.ChunkStatus");
        statuses = new ArrayList<>((List<?>) names.method(statusType, 0, "getStatusList").invoke(null));
        Method statusName = names.method(statusType, 0, "getName");
        List<String> statusNames = new ArrayList<>();
        for (Object status : statuses) statusNames.add(((String) statusName.invoke(status)).replace("minecraft:", ""));
        int first = statusNames.indexOf("biomes");
        beforeBiomes = first - 1;
        Class<?> pyramidType = names.type("world.level.chunk.status.ChunkPyramid");
        Object pyramid = names.field(pyramidType, "GENERATION_PYRAMID").get(null);
        Method stepTo = names.method(pyramidType, 1, "getStepTo");
        for (int i = first; i < statusNames.indexOf("features"); i += 1) {
            steps.add(new Step(statusNames.get(i), stepTo.invoke(pyramid, statuses.get(i))));
        }
        emptyHolder = holder(newChunk(0, 0));

        try {
            Object worker = names.field(chunkMap.getClass(), "worker").get(chunkMap);
            @SuppressWarnings("unchecked")
            Map<Long, Object> cache = (Map<Long, Object>) names.field(worker.getClass(), "regionCacheForBlender").get(worker);
            oldChunks = cache;
        } catch (RuntimeException e) {
            System.out.println("[seedbridge] cannot skip reading save files: " + e);
        }
        isNoise = generator.getClass() == names.type("world.level.levelgen.NoiseBasedChunkGenerator");
        Estimate found = null;
        try {
            found = new Estimate(names, blocks, generator, randomState, minY);
        } catch (ReflectiveOperationException | RuntimeException e) {
            System.out.println("[seedbridge] no estimate for " + id + ": " + Bridge.cause(e));
        }
        estimate = found;

        Object biomeSource = names.method(generatorType, 0, "getBiomeSource").invoke(generator);
        BigGlobe globe = null;
        try {
            globe = new BigGlobe(names, generator, biomeSource, level, minY, height);
            globe.column(0, 0, 1);
            System.out.println("[seedbridge] using Big Globe's own distant terrain in " + id);
        } catch (Throwable e) {
            if (!"not Big Globe".equals(e.getMessage())) System.out.println("[seedbridge] no distant terrain of Big Globe: " + Bridge.cause(e));
            globe = null;
        }
        bigGlobe = globe;
        Method possible = names.method(names.type("world.level.biome.BiomeSource"), 0, "possibleBiomes");
        for (Object biome : (Iterable<?>) possible.invoke(biomeSource)) biome(biome);
    }

    private Object findContainerFactory(Class<?> type, Class<?> levelType) throws ReflectiveOperationException {
        if (!type.isAssignableFrom(names.type("core.Registry"))) {
            return names.method(levelType, 0, "palettedContainerFactory").invoke(level);
        }
        Object registries = names.method(levelType, 0, "registryAccess").invoke(level);
        Object key = names.field(names.type("core.registries.Registries"), "BIOME").get(null);
        return names.method(names.type("core.RegistryAccess"), 1, "registryOrThrow", "lookupOrThrow").invoke(registries, key);
    }

    private int biome(Object holder) {
        Integer known = biomeIndex.get(holder);
        if (known != null) return known;
        synchronized (biomes) {
            try {
                String name = (String) biomeName.invoke(holder);
                int at = biomes.indexOf(name);
                if (at < 0) {
                    biomes.add(name);
                    at = biomes.size() - 1;
                }
                biomeIndex.put(holder, at);
                return at;
            } catch (ReflectiveOperationException e) {
                throw new IllegalStateException(e);
            }
        }
    }

    // ---- chunks -----------------------------------------------------------------------------------------------------

    private static long key(int x, int z) {
        return (long) x << 32 | (z & 0xffffffffL);
    }

    /** Minecraft would search a whole region file for old chunks. There are none. */
    private void skipOldChunks(int x, int z) {
        if (oldChunks == null) return;
        synchronized (oldChunks) {
            for (int dz = -8; dz <= 8; dz += 16) {
                for (int dx = -8; dx <= 8; dx += 16) {
                    long region = (x + dx >> 5) & 0xffffffffL | (long) (z + dz >> 5) << 32;
                    if (!oldChunks.containsKey(region)) oldChunks.put(region, NO_OLD_CHUNKS);
                }
            }
        }
    }

    private static final Object NO_OLD_CHUNKS = CompletableFuture.completedFuture(new BitSet());

    private Object newChunk(int x, int z) throws ReflectiveOperationException {
        Object chunk = newProtoChunk.newInstance(newChunkPos.newInstance(x, z), noUpgrade, level, containerFactory, null);
        setStatus.invoke(chunk, statuses.get(beforeBiomes));
        return chunk;
    }

    /** What Minecraft keeps chunks in while they are generated. */
    private Object holder(Object chunk) throws ReflectiveOperationException {
        Object holder = unsafe.allocateInstance(holderType);
        Object done = CompletableFuture.completedFuture(resultOf.invoke(null, chunk));
        AtomicReferenceArray<Object> futures = new AtomicReferenceArray<>(statuses.size());
        for (int i = 0; i < statuses.size(); i += 1) futures.set(i, done);
        Object last = statuses.get(statuses.size() - 1);
        holderFutures.set(holder, futures);
        holderAllowed.set(holder, last);
        holderStarted.set(holder, new AtomicReference<>(last));
        holderPos.set(holder, getPos.invoke(chunk));
        return holder;
    }

    private void run(Step step, Object chunk, int x, int z) throws ReflectiveOperationException {
        skipOldChunks(x, z);
        Object[] near = new Object[9];
        for (int dz = -step.biomeRadius; dz <= step.biomeRadius; dz += 1) {
            for (int dx = -step.biomeRadius; dx <= step.biomeRadius; dx += 1) {
                near[dz * 3 + dx + 4] = holder(dx == 0 && dz == 0 ? chunk : shape(x + dx, z + dz));
            }
        }
        InvocationHandler supply = (proxy, method, args) -> {
            if (args == null || args.length != 2) return null;
            int dx = (int) args[0] - x;
            int dz = (int) args[1] - z;
            Object holder = Math.abs(dx) <= 1 && Math.abs(dz) <= 1 ? near[dz * 3 + dx + 4] : null;
            return holder == null ? emptyHolder : holder;
        };
        Object supplier = Proxy.newProxyInstance(names.loader, new Class<?>[] {initializer}, supply);
        Object cache = createCache.invoke(null, x, z, step.radius, supplier);
        ((CompletableFuture<?>) step.apply.invoke(step.step, context, cache, chunk)).join();
    }

    /** Computes a value once, even if several threads ask for it. */
    private static <V> V compute(Map<Long, CompletableFuture<V>> map, long key, Callable<V> make) {
        CompletableFuture<V> future;
        boolean isNew = false;
        synchronized (map) {
            future = map.get(key);
            if (future == null) {
                future = new CompletableFuture<>();
                map.put(key, future);
                isNew = true;
            }
        }
        if (isNew) {
            try {
                future.complete(make.call());
            } catch (Throwable e) {
                synchronized (map) {
                    map.remove(key);
                }
                future.completeExceptionally(Bridge.cause(e));
            }
        }
        return future.join();
    }

    /** A chunk that has at least its biomes. */
    private Object shape(int x, int z) {
        return compute(shapes, key(x, z), () -> {
            Object chunk = newChunk(x, z);
            run(steps.get(0), chunk, x, z);
            return chunk;
        });
    }

    /** The columns of a chunk, by z and x. */
    short[][] chunk(int x, int z) {
        return compute(chunks, key(x, z), () -> {
            Object chunk = shape(x, z);
            for (int i = 1; i < steps.size(); i += 1) run(steps.get(i), chunk, x, z);
            return read(chunk, x, z);
        });
    }

    private short[][] read(Object chunk, int x, int z) throws ReflectiveOperationException {
        Object all = getSections.invoke(chunk);
        int count = Array.getLength(all);
        Object[] sections = new Object[count];
        for (int i = 0; i < count; i += 1) {
            Object section = Array.get(all, i);
            if (!Fast.isEmpty(section)) sections[i] = section;
        }
        short[][] columns = new short[256][];
        Blocks.Kind[] kinds = new Blocks.Kind[height];
        for (int at = 0; at < 256; at += 1) {
            int cx = at & 15;
            int cz = at >> 4;
            Object lastState = null;
            Blocks.Kind lastKind = null;
            for (int i = 0; i < count; i += 1) {
                if (sections[i] == null) {
                    Arrays.fill(kinds, i * 16, i * 16 + 16, null);
                    continue;
                }
                for (int dy = 0; dy < 16; dy += 1) {
                    Object state = Fast.block(sections[i], cx, dy, cz);
                    if (state != lastState) {
                        lastState = state;
                        lastKind = blocks.of(state);
                    }
                    kinds[i * 16 + dy] = lastKind;
                }
            }
            int top = topOf(kinds);
            Object biome = chunkBiome.invoke(chunk, (x * 16 + cx) >> 2, (minY + Math.max(0, coverOf(kinds, top))) >> 2, (z * 16 + cz) >> 2);
            columns[at] = encode(kinds, top, biome(biome));
        }
        return columns;
    }

    private static int topOf(Blocks.Kind[] kinds) {
        for (int i = kinds.length - 1; i >= 0; i -= 1) if (isSolid(kinds[i])) return i;
        return -1;
    }

    /** Like `topOf`, but of fluid on top of the ground. */
    private static int coverOf(Blocks.Kind[] kinds, int top) {
        for (int i = kinds.length - 1; i > top; i -= 1) if (kinds[i] != null && kinds[i].matter == Blocks.FLUID) return i;
        return top;
    }

    private static boolean isSolid(Blocks.Kind kind) {
        return kind != null && kind.matter == Blocks.SOLID;
    }

    /**
     * A column: biome, Y of the fluid on top of the ground or NONE, that fluid, how many solid runs. For each run from
     * the top: Y above it, Y of its lowest block, how many strata, and for each stratum its block and its depth.
     */
    private short[] encode(Blocks.Kind[] kinds, int top, int biome) {
        short[] out = new short[128];
        int n = 4;
        out[0] = (short) biome;
        out[1] = NONE;
        for (int i = kinds.length - 1; i > top; i -= 1) {
            if (kinds[i] == null || kinds[i].matter != Blocks.FLUID) continue;
            out[1] = (short) (minY + i + 1);
            out[2] = (short) kinds[i].id;
            break;
        }
        int runs = 0;
        for (int i = top; i >= 0; runs += 1) {
            int bottom = i;
            while (bottom > 0 && isSolid(kinds[bottom - 1])) bottom -= 1;
            if (n + 80 > out.length) out = Arrays.copyOf(out, out.length * 2);
            out[n] = (short) (minY + i + 1);
            out[n + 1] = (short) (minY + bottom);
            int limit = runs == 0 ? 24 : 4;
            int found = 0;
            int last = -1;
            for (int y = i; y >= bottom && found < limit; y -= 1) {
                if (kinds[y].id == last) continue;
                last = kinds[y].id;
                out[n + 3 + found * 2] = (short) last;
                out[n + 4 + found * 2] = (short) (i - y);
                found += 1;
            }
            out[n + 2] = (short) found;
            n += 3 + found * 2;
            i = bottom - 1;
            while (i >= 0 && !isSolid(kinds[i])) i -= 1;
        }
        out[3] = (short) runs;
        return Arrays.copyOf(out, n);
    }

    // ---- distant terrain --------------------------------------------------------------------------------------------

    private static short[] strataOf(short[] column) {
        int count = Math.min(6, column[6]);
        short[] strata = Arrays.copyOfRange(column, 6, 7 + count * 2);
        strata[0] = (short) count;
        return strata;
    }

    /** Whether the ground around a column rises or falls by more than its width. */
    static boolean isSteep(short[] column, int step, short[]... neighbours) {
        for (short[] other : neighbours) if (column[3] > 0 && other[3] > 0 && Math.abs(column[4] - other[4]) > step * 1.2) return true;
        return false;
    }

    /** A column of a finished chunk, as an example for others. */
    record Example(int x, int z, short[] column, boolean isSteep) {}

    /** Examples of surfaces by biome and whether there is fluid: with Minecraft's own generator, little else matters. */
    private final Map<Integer, Map<Integer, Example>> surfaces = new ConcurrentHashMap<>();
    /** Surfaces this far apart in height may differ. */
    private static final int SURFACE_HEIGHT = 24;

    private Map<Integer, Example> surfacesLike(short[] column) {
        return surfaces.computeIfAbsent(column[0] * 2 + (column[1] != NONE ? 1 : 0), key -> new ConcurrentHashMap<>());
    }

    private static Example nearest(Map<Integer, Example> examples, int height) {
        Example best = null;
        for (Example example : examples.values()) {
            if (best == null || Math.abs(example.column[4] - height) < Math.abs(best.column[4] - height)) best = example;
        }
        return best;
    }

    private Example typicalSurface(short[] plain, int x, int z) {
        Map<Integer, Example> like = surfacesLike(plain);
        Example best = nearest(like, plain[4]);
        if (best != null && Math.abs(best.column[4] - plain[4]) <= SURFACE_HEIGHT) return best;
        // Generating chunks takes long, so everything in them is worth remembering.
        for (Example example : examplesOf(x, z)) if (!example.isSteep) surfacesLike(example.column).putIfAbsent(example.column[4] >> 3, example);
        best = nearest(like, plain[4]);
        if (best != null && Math.abs(best.column[4] - plain[4]) <= SURFACE_HEIGHT) return best;
        short[] column = plain.clone();
        if (best != null) column = best.column.clone();
        else {
            // Estimates differ a little from finished chunks.
            short[] same = chunk(x >> 4, z >> 4)[(z & 15) << 4 | x & 15];
            if (same[3] > 0) column = same.clone();
        }
        column[4] = plain[4];
        Example made = new Example(x, z, column, false);
        like.putIfAbsent(plain[4] >> 3, made);
        return made;
    }

    /** Examples for the surfaces of a distant tile: columns of a few of its chunks. */
    List<Example> examples(short[][] columns, int size, int x0, int z0, int step, Executor pool) {
        if (isNoise) return List.of();
        // Chunks from all biomes and heights of the tile.
        List<Integer> order = new ArrayList<>();
        for (int at = 0; at < columns.length; at += 1) if (columns[at][3] > 0) order.add(at);
        order.sort(Comparator.<Integer>comparingInt(at -> columns[at][0]).thenComparingInt(at -> columns[at][1] != NONE ? 1 : 0)
            .thenComparingInt(at -> columns[at][4]));
        Set<Integer> picks = new LinkedHashSet<>();
        int count = 12;
        for (int i = 0; i < count && !order.isEmpty(); i += 1) picks.add(order.get((int) ((i + 0.5) * order.size() / count)));
        for (int from = 0; from < order.size() && picks.size() < 40;) {
            int to = from;
            while (to < order.size() && columns[order.get(to)][0] == columns[order.get(from)][0]
                && columns[order.get(to)][1] != NONE == (columns[order.get(from)][1] != NONE)) to += 1;
            picks.add(order.get((from + to) / 2));
            from = to;
        }
        List<CompletableFuture<List<Example>>> jobs = new ArrayList<>();
        for (int pick : picks) {
            int x = x0 + pick % size * step;
            int z = z0 + pick / size * step;
            jobs.add(CompletableFuture.supplyAsync(() -> examplesOf(x, z), pool));
        }
        List<Example> all = new ArrayList<>();
        for (CompletableFuture<List<Example>> job : jobs) all.addAll(job.join());
        return all;
    }

    private List<Example> examplesOf(int x, int z) {
        short[][] real = chunk(x >> 4, z >> 4);
        Map<List<Object>, Example> found = new LinkedHashMap<>();
        int own = (z & 15) << 4 | x & 15;
        for (int i = 0; i < 256; i += 1) {
            int at = (own + i) & 255;
            short[] column = real[at];
            if (column[3] == 0) continue;
            int cx = at & 15;
            int cz = at >> 4;
            boolean steep = isSteep(column, 1, real[cx > 0 ? at - 1 : at + 1], real[cz > 0 ? at - 16 : at + 16]);
            List<Object> kind = List.of(column[0], column[4] >> 4, column[1] != NONE, steep);
            found.putIfAbsent(kind, new Example((x >> 4 << 4) + cx, (z >> 4 << 4) + cz, column, steep));
        }
        return new ArrayList<>(found.values());
    }

    /** Gives a column of `column()` the surface of the example that is most like it. */
    short[] withSurface(short[] plain, int x, int z, int step, boolean isSteep, List<Example> examples) {
        if (plain[3] == 0) return plain;
        Example best = isNoise ? typicalSurface(plain, x, z) : null;
        double bestScore = Double.MAX_VALUE;
        for (Example example : examples) {
            short[] column = example.column;
            double score = (column[0] == plain[0] ? 0 : 6) + (column[1] != NONE == (plain[1] != NONE) ? 0 : 12)
                + (example.isSteep == isSteep ? 0 : 1.5) + Math.abs(column[4] - plain[4]) / 8.0
                + (Math.abs(example.x - x) + Math.abs(example.z - z)) / (step * 24.0);
            if (score >= bestScore) continue;
            bestScore = score;
            best = example;
        }
        if (best == null) return plain;
        short[] strata = strataOf(best.column);
        int rest = 7 + plain[6] * 2;
        short[] out = new short[6 + strata.length + plain.length - rest];
        System.arraycopy(plain, 0, out, 0, 6);
        System.arraycopy(strata, 0, out, 6, strata.length);
        System.arraycopy(plain, rest, out, 6 + strata.length, plain.length - rest);
        return out;
    }

    /**
     * A single column without its surface, made without generating its chunk. Caves more than `depth` blocks below
     * the ground are left out.
     */
    short[] column(int x, int z, int depth) {
        try {
            Blocks.Kind[] kinds = new Blocks.Kind[height];
            if (estimate != null) estimate.fill(kinds, x, z, depth, hasGround());
            else baseColumn(kinds, x, z);
            int top = topOf(kinds);
            if (hasGround() && top > depth) Arrays.fill(kinds, 0, top - depth, kinds[top]);
            int topY = minY + Math.max(0, coverOf(kinds, top));
            return encode(kinds, top, biome(levelBiome.invoke(level, x >> 2, topY >> 2, z >> 2)));
        } catch (InvocationTargetException e) {
            throw new CompletionException(e.getCause());
        } catch (ReflectiveOperationException e) {
            throw new CompletionException(e);
        }
    }

    /** Whether whole tiles can be worked out at once, see `rows`. */
    boolean hasRows() {
        return bigGlobe != null;
    }

    /** Works out the rows `from` to `to` of a tile, with their surface. */
    void rows(short[][] columns, int size, int from, int to, int x0, int z0, int level, boolean hasCaves) {
        try {
            int step = 1 << level;
            int lod = level == 0 && !hasCaves ? BigGlobe.SURFACE_ONLY : level;
            // One more row and column to tell how steep the ground is.
            Object[] sources = new Object[(size + 1) * (to - from + 1)];
            for (int j = 0; j <= to - from; j += 1) {
                for (int i = 0; i <= size; i += 1) sources[j * (size + 1) + i] = bigGlobe.column(x0 + i * step, z0 + (from + j) * step, lod);
            }
            Blocks.Kind[] kinds = new Blocks.Kind[height];
            for (int j = from; j < to; j += 1) {
                for (int i = 0; i < size; i += 1) {
                    int at = (j - from) * (size + 1) + i;
                    bigGlobe.fill(blocks, kinds, sources[at], sources[at + 1], sources[at + size + 1], sources[at + size + 2]);
                    int top = topOf(kinds);
                    int topY = minY + Math.max(0, coverOf(kinds, top));
                    columns[j * size + i] = encode(kinds, top, biome(bigGlobe.biome(sources[at], topY)));
                }
            }
        } catch (RuntimeException | Error e) {
            throw e;
        } catch (Throwable e) {
            throw new CompletionException(e);
        }
    }

    private void baseColumn(Blocks.Kind[] kinds, int x, int z) throws ReflectiveOperationException {
        Object column = baseColumn.invoke(generator, x, z, level, randomState);
        Object[] states = (Object[]) columnBlocks.get(column);
        int from = columnMinY.getInt(column) - minY;
        Object lastState = null;
        Blocks.Kind lastKind = null;
        for (int i = Math.max(0, -from); i < states.length && i + from < height; i += 1) {
            if (states[i] == null) continue;
            if (states[i] != lastState) {
                lastState = states[i];
                lastKind = blocks.of(lastState);
            }
            kinds[i + from] = lastKind;
        }
    }

    /** Set once it is known that there is nothing below the ground worth seeing from afar. */
    volatile boolean isOpen;

    private boolean hasGround() {
        return !hasCeiling && !isOpen;
    }
}
