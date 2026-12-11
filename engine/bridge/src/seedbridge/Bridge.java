package seedbridge;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.IntConsumer;

/** Runs inside a Minecraft server and hands the terrain of its generators to the viewer. */
public final class Bridge {
    /** Columns of a tile, with a border of one. */
    private static final int SIZE = 66;

    private final Map<String, String> options = new HashMap<>();
    private final Instrumentation instrumentation;
    private final Map<String, Dimension> dimensions = new LinkedHashMap<>();
    private final ExecutorService pool;
    private Blocks blocks;
    private volatile String info;

    private Bridge(String arguments, Instrumentation instrumentation) {
        this.instrumentation = instrumentation;
        for (String option : arguments.split(";")) {
            String[] part = option.split("=", 2);
            options.put(part[0], part[1]);
        }
        pool = Executors.newFixedThreadPool(Math.max(1, Runtime.getRuntime().availableProcessors() - 1), runnable -> {
            Thread thread = new Thread(runnable, "seed-bridge");
            thread.setDaemon(true);
            thread.setPriority(Thread.NORM_PRIORITY - 1);
            return thread;
        });
    }

    /** Options: port, token, origin, parent (a process) and names (a file), as key=value;key=value. */
    public static void premain(String arguments, Instrumentation instrumentation) {
        Bridge bridge = new Bridge(arguments, instrumentation);
        bridge.stopWithParent();
        Thread thread = new Thread(() -> {
            try {
                bridge.start();
                System.out.println("[seedbridge] ready");
            } catch (Throwable e) {
                System.out.println("[seedbridge] failed: " + cause(e));
                e.printStackTrace(System.out);
            }
        }, "seed-bridge-start");
        thread.setDaemon(true);
        thread.start();
    }

    /** Ends the server together with the viewer, even if that crashed. */
    private void stopWithParent() {
        if (!options.containsKey("parent")) return;
        ProcessHandle.of(Long.parseLong(options.get("parent")))
            .ifPresentOrElse(parent -> parent.onExit().thenRun(() -> Runtime.getRuntime().halt(0)), () -> Runtime.getRuntime().halt(0));
    }

    /** What went wrong in the first place. */
    static Throwable cause(Throwable e) {
        while ((e instanceof InvocationTargetException || e instanceof CompletionException) && e.getCause() != null) e = e.getCause();
        return e;
    }

    private void start() throws Exception {
        open(Thread.class);
        Object server = null;
        while (server == null) {
            Thread.sleep(50);
            server = findServer();
        }
        Class<?> type = server.getClass();
        open(type);
        Names names = new Names(type.getClassLoader(), options.get("names"));
        Class<?> serverType = names.type("server.MinecraftServer");
        Method isReady = names.method(serverType, 0, "isReady");
        while (!(boolean) isReady.invoke(server)) Thread.sleep(50);

        blocks = new Blocks(names);
        Throwable failure = null;
        for (Object level : (Iterable<?>) names.method(serverType, 0, "getAllLevels").invoke(server)) {
            try {
                Dimension dimension = new Dimension(names, blocks, level);
                dimensions.put(dimension.id, dimension);
            } catch (Throwable e) {
                failure = cause(e);
                System.out.println("[seedbridge] dimension skipped: " + failure);
                failure.printStackTrace(System.out);
            }
        }
        if (dimensions.isEmpty()) throw new IllegalStateException("No dimension can be generated: " + failure);

        InetSocketAddress address = new InetSocketAddress(InetAddress.getByName("127.0.0.1"), Integer.parseInt(options.get("port")));
        HttpServer http = HttpServer.create(address, 64);
        http.setExecutor(Executors.newCachedThreadPool(runnable -> {
            Thread thread = new Thread(runnable, "seed-bridge-http");
            thread.setDaemon(true);
            return thread;
        }));
        http.createContext("/", this::handle);
        http.start();
    }

    /** Lets this program look into a module. */
    private void open(Class<?> type) {
        Module module = type.getModule();
        if (!module.isNamed()) return;
        Map<String, Set<Module>> all = new HashMap<>();
        Set<Module> self = Set.of(Bridge.class.getModule());
        for (String name : module.getPackages()) all.put(name, self);
        instrumentation.redefineModule(module, Set.of(), all, all, Set.of(), Map.of());
    }

    /** The server is what the thread named "Server thread" was started to run. */
    private Object findServer() throws ReflectiveOperationException {
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (!thread.getName().equals("Server thread")) continue;
            Object task;
            try {
                Field holder = Thread.class.getDeclaredField("holder");
                holder.setAccessible(true);
                Object held = holder.get(thread);
                Field field = held.getClass().getDeclaredField("task");
                field.setAccessible(true);
                task = field.get(held);
            } catch (NoSuchFieldException older) {
                Field field = Thread.class.getDeclaredField("target");
                field.setAccessible(true);
                task = field.get(thread);
            }
            if (task == null) continue;
            open(task.getClass());
            for (Field field : task.getClass().getDeclaredFields()) {
                field.setAccessible(true);
                Object value = field.get(task);
                if (value instanceof AtomicReference<?> reference) value = reference.get();
                if (value == null) continue;
                for (Class<?> c = value.getClass(); c != null; c = c.getSuperclass()) {
                    if (c.getName().equals("net.minecraft.server.MinecraftServer")) return value;
                }
            }
        }
        return null;
    }

    // ---- requests ---------------------------------------------------------------------------------------------------

    private void handle(HttpExchange exchange) throws IOException {
        try (exchange) {
            exchange.getResponseHeaders().set("Access-Control-Allow-Origin", options.get("origin"));
            Map<String, String> query = new HashMap<>();
            String raw = exchange.getRequestURI().getQuery();
            if (raw != null) {
                for (String part : raw.split("&")) {
                    String[] pair = part.split("=", 2);
                    query.put(pair[0], pair.length > 1 ? pair[1] : "");
                }
            }
            if (!options.get("token").equals(query.get("token"))) {
                respond(exchange, 403, "text/plain", "forbidden".getBytes(StandardCharsets.UTF_8));
                return;
            }
            try {
                if (exchange.getRequestURI().getPath().equals("/info")) {
                    respond(exchange, 200, "application/json", info().getBytes(StandardCharsets.UTF_8));
                } else {
                    Dimension dimension = dimensions.get(query.get("dimension"));
                    if (dimension == null) throw new IllegalArgumentException("There is no dimension " + query.get("dimension"));
                    byte[] tile = tile(dimension, Integer.parseInt(query.get("level")),
                        Integer.parseInt(query.get("x")), Integer.parseInt(query.get("z")), !"0".equals(query.get("caves")));
                    respond(exchange, 200, "application/octet-stream", tile);
                }
            } catch (Throwable e) {
                Throwable cause = cause(e);
                System.out.println("[seedbridge] request failed: " + cause);
                cause.printStackTrace(System.out);
                respond(exchange, 500, "text/plain", String.valueOf(cause).getBytes(StandardCharsets.UTF_8));
            }
        }
    }

    private static void respond(HttpExchange exchange, int status, String type, byte[] body) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", type);
        exchange.sendResponseHeaders(status, body.length);
        exchange.getResponseBody().write(body);
    }

    private static String quote(String text) {
        return '"' + text.replace("\\", "\\\\").replace("\"", "\\\"") + '"';
    }

    private static String list(List<String> items) {
        return "[" + String.join(",", items.stream().map(Bridge::quote).toList()) + "]";
    }

    /** Describes all dimensions. Samples spread over each tell which blocks it is made of. */
    private synchronized String info() {
        if (info != null) return info;
        List<String> parts = new ArrayList<>();
        List<String> broken = new ArrayList<>();
        for (Dimension dimension : dimensions.values()) {
            List<CompletableFuture<String>> samples = new ArrayList<>();
            for (int i = 0; i < 96; i += 1) {
                if (dimension.hasRows()) {
                    // Rows of a near and of some distant tiles, which cover far more.
                    int row = i * 2 % 64;
                    int level = i < 32 ? 0 : i < 64 ? 4 : 8;
                    samples.add(CompletableFuture.supplyAsync(() -> {
                        short[][] columns = new short[SIZE * (row + 2)][];
                        dimension.rows(columns, SIZE, row, row + 2, -32 << level, -32 << level, level, true);
                        return survey(dimension, Arrays.copyOfRange(columns, SIZE * row, columns.length));
                    }, pool));
                    continue;
                }
                int reach = 24 * (i % 12 + 1) * (i % 12 + 1);
                int x = (int) (Math.sin(i * 2.4) * reach);
                int z = (int) (Math.cos(i * 2.4) * reach);
                samples.add(CompletableFuture.supplyAsync(() -> survey(dimension, dimension.chunk(x, z)), pool));
            }
            int lava = 0;
            int fluids = 0;
            int open = 0;
            try {
                for (CompletableFuture<String> sample : samples) {
                    String result = sample.join();
                    if (result.startsWith("minecraft:lava")) lava += 1;
                    if (!result.startsWith("none")) fluids += 1;
                    if (result.endsWith(" open")) open += 1;
                }
            } catch (CompletionException e) {
                System.out.println("[seedbridge] " + dimension.id + " cannot be generated: " + cause(e));
                cause(e).printStackTrace(System.out);
                broken.add(dimension.id);
                continue;
            }
            dimension.isOpen = open > 10;
            String fluid = dimension.isOpen || fluids == 0 && dimension.seaLevel <= dimension.minY ? "none" : lava * 2 > fluids ? "lava" : "water";
            parts.add("{\"id\":" + quote(dimension.id) + ",\"minY\":" + dimension.minY + ",\"height\":" + dimension.height
                + ",\"seaLevel\":" + dimension.seaLevel + ",\"hasCeiling\":" + dimension.hasCeiling + ",\"fluid\":" + quote(fluid)
                + ",\"biomes\":" + list(dimension.biomes) + "}");
        }
        info = "{\"dimensions\":[" + String.join(",", parts) + "],\"blocks\":" + list(blocks.ids()) + ",\"broken\":" + list(broken) + "}";
        return info;
    }

    private String survey(Dimension dimension, short[][] columns) {
        String fluid = "none";
        boolean isOpen = false;
        for (short[] column : columns) {
            if (column[3] == 0) isOpen = true;
            if (column[1] != Dimension.NONE && column[1] >= dimension.seaLevel - 1) fluid = blocks.id(column[2]);
        }
        return fluid + (isOpen ? " open" : "");
    }

    /** Lists the blocks of a column. */
    private static void collect(short[] column, Set<Integer> found) {
        if (column[1] != Dimension.NONE) found.add((int) column[2]);
        int at = 4;
        for (int run = 0; run < column[3]; run += 1) {
            int strata = column[at + 2];
            for (int i = 0; i < strata; i += 1) found.add((int) column[at + 3 + i * 2]);
            at += 3 + strata * 2;
        }
    }

    /** Spreads work for every column of a tile over the pool. */
    private void forAll(List<CompletableFuture<?>> jobs, IntConsumer work) {
        for (int start = 0; start < SIZE * SIZE; start += 22) {
            int from = start;
            jobs.add(CompletableFuture.runAsync(() -> {
                for (int at = from; at < from + 22; at += 1) work.accept(at);
            }, pool));
        }
    }

    /** The columns of a tile, by z and x, after a list of the blocks in them. */
    private byte[] tile(Dimension dimension, int level, int tx, int tz, boolean hasCaves) {
        int step = 1 << level;
        int x0 = tx * 64 * step - step;
        int z0 = tz * 64 * step - step;
        short[][] columns = new short[SIZE * SIZE][];
        List<CompletableFuture<?>> jobs = new ArrayList<>();
        if (dimension.hasRows()) {
            for (int row = 0; row < SIZE; row += 3) {
                int from = row;
                jobs.add(CompletableFuture.runAsync(() -> dimension.rows(columns, SIZE, from, from + 3, x0, z0, level, hasCaves), pool));
            }
        } else if (level == 0) {
            // Columns of the same chunk are generated together.
            Map<Long, List<Integer>> byChunk = new LinkedHashMap<>();
            for (int at = 0; at < columns.length; at += 1) {
                int i = at % SIZE;
                int j = at / SIZE;
                long key = (long) (x0 + i * step >> 4) << 32 | (z0 + j * step >> 4) & 0xffffffffL;
                byChunk.computeIfAbsent(key, k -> new ArrayList<>()).add(at);
            }
            byChunk.forEach((key, members) -> jobs.add(CompletableFuture.runAsync(() -> {
                short[][] chunk = dimension.chunk((int) (key >> 32), (int) (long) key);
                for (int at : members) {
                    int x = x0 + at % SIZE * step;
                    int z = z0 + at / SIZE * step;
                    columns[at] = chunk[(z & 15) << 4 | x & 15];
                }
            }, pool)));
        } else {
            forAll(jobs, at -> columns[at] = dimension.column(x0 + at % SIZE * step, z0 + at / SIZE * step, level <= 2 ? 32 : 16));
            for (CompletableFuture<?> job : jobs) job.join();
            jobs.clear();
            boolean[] isSteep = new boolean[columns.length];
            for (int at = 0; at < columns.length; at += 1) {
                short[] beside = columns[at % SIZE > 0 ? at - 1 : at + 1];
                short[] above = columns[at >= SIZE ? at - SIZE : at + SIZE];
                isSteep[at] = Dimension.isSteep(columns[at], step, beside, above);
            }
            List<Dimension.Example> examples = dimension.examples(columns, SIZE, x0, z0, step, pool);
            forAll(jobs, at -> columns[at] = dimension.withSurface(columns[at], x0 + at % SIZE * step, z0 + at / SIZE * step, step, isSteep[at], examples));
        }
        for (CompletableFuture<?> job : jobs) job.join();

        Set<Integer> found = new LinkedHashSet<>();
        int length = 0;
        for (short[] column : columns) {
            collect(column, found);
            length += column.length;
        }
        StringBuilder palette = new StringBuilder("[");
        for (int id : found) {
            if (palette.length() > 1) palette.append(',');
            palette.append('[').append(id).append(',').append(quote(blocks.id(id))).append(',').append(blocks.color(id)).append(']');
        }
        byte[] text = palette.append(']').toString().getBytes(StandardCharsets.UTF_8);
        int start = 4 + (text.length + 3) / 4 * 4;
        ByteBuffer out = ByteBuffer.allocate(start + length * 2).order(ByteOrder.LITTLE_ENDIAN);
        out.putInt(text.length).put(text).position(start);
        for (short[] column : columns) for (short value : column) out.putShort(value);
        return out.array();
    }
}
