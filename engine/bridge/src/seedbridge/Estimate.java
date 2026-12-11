package seedbridge;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/**
 * Works out single columns of Minecraft's own noise generator. Up to 26.2, Minecraft prepares so much for each that
 * generating a whole chunk is hardly slower. This evaluates the terrain's density directly instead.
 */
final class Estimate {
    private static final class Handles {
        static MethodHandle density, context;
    }

    /** Kept apart so that the handles become constants. */
    private static final class Calls {
        static final MethodHandle DENSITY = Handles.density, CONTEXT = Handles.context;

        static double density(Object function, Object context) {
            try {
                return (double) DENSITY.invokeExact(function, context);
            } catch (Throwable e) {
                throw new IllegalStateException(e);
            }
        }

        static Object context(int x, int y, int z) {
            try {
                return (Object) CONTEXT.invokeExact(x, y, z);
            } catch (Throwable e) {
                throw new IllegalStateException(e);
            }
        }
    }

    /** What a thread knows about the column it works on. */
    private static final class Column {
        int x, z;
        Object flat;
        /** The cell in which the previous column had its ground. */
        int ground = Integer.MAX_VALUE / 2;
        double[] memory = new double[64];
    }

    private static final ThreadLocal<Column> COLUMN = ThreadLocal.withInitial(Column::new);

    private final Object density;
    private final int minY, cellHeight, cells, seaLevel, memories;
    private final Blocks.Kind rock, fluid;
    private final int offset;

    /** Fails if the generator works in some other way. */
    Estimate(Names names, Blocks blocks, Object generator, Object randomState, int levelMinY) throws ReflectiveOperationException {
        String base = "world.level.levelgen.";
        if (generator.getClass() != names.type(base + "NoiseBasedChunkGenerator")) throw new IllegalStateException("not a noise generator");
        Object holder = names.method(generator.getClass(), 0, "generatorSettings").invoke(generator);
        Object settings = names.method(names.type("core.Holder"), 0, "value").invoke(holder);
        Object noise = names.method(settings.getClass(), 0, "noiseSettings").invoke(settings);
        minY = (int) names.method(noise.getClass(), 0, "minY").invoke(noise);
        cellHeight = (int) names.method(noise.getClass(), 0, "getCellHeight").invoke(noise);
        cells = (int) names.method(noise.getClass(), 0, "height").invoke(noise) / cellHeight;
        seaLevel = (int) names.method(settings.getClass(), 0, "seaLevel").invoke(settings);
        rock = blocks.of(names.method(settings.getClass(), 0, "defaultBlock").invoke(settings));
        fluid = blocks.of(names.method(settings.getClass(), 0, "defaultFluid").invoke(settings));
        offset = minY - levelMinY;

        Class<?> functionType = names.type(base + "DensityFunction");
        Class<?> contextType = names.type(base + "DensityFunction$SinglePointContext");
        Method compute = names.method(functionType, 1, "compute");
        MethodHandles.Lookup lookup = MethodHandles.lookup();
        Handles.density = lookup.unreflect(compute).asType(MethodType.methodType(double.class, Object.class, Object.class));
        Constructor<?> newContext = Names.constructor(contextType, 3);
        Handles.context = lookup.unreflectConstructor(newContext).asType(MethodType.methodType(Object.class, int.class, int.class, int.class));

        Object router = names.method(randomState.getClass(), 0, "router").invoke(randomState);
        Object plain = names.method(router.getClass(), 0, "finalDensity").invoke(router);
        Class<?> markerType = names.type(base + "DensityFunctions$Marker");
        Method markerKind = names.method(markerType, 0, "type");
        Method wrapped = names.method(markerType, 0, "wrapped");
        Method mapAll = names.method(functionType, 1, "mapAll");
        Class<?> visitorType = mapAll.getParameterTypes()[0];
        Map<Object, Object> replaced = new HashMap<>();
        int[] count = {0};
        // Whatever is the same all the way up a column is only computed once for it.
        Object visitor = Proxy.newProxyInstance(names.loader, new Class<?>[] {visitorType}, (proxy, method, args) -> {
            if (args == null || args.length != 1) return null;
            if (method.isDefault()) return args[0]; // noises stay as they are
            if (!markerType.isInstance(args[0])) return args[0];
            String kind = ((Enum<?>) markerKind.invoke(args[0])).name();
            Object inner = wrapped.invoke(args[0]);
            if (!kind.equals("FlatCache") && !kind.equals("Cache2D")) return inner;
            Object known = replaced.get(inner);
            if (known == null) {
                known = remembering(names.loader, functionType, compute, inner, count[0]++, kind.equals("FlatCache"));
                replaced.put(inner, known);
            }
            return known;
        });
        density = mapAll.invoke(plain, visitor);
        memories = count[0];
        fill(new Blocks.Kind[16], 0, 0, 0, true);
        System.out.println("[seedbridge] estimate with " + memories + " memories");
    }

    private static Object remembering(ClassLoader loader, Class<?> type, Method compute, Object inner, int slot, boolean isFlat) {
        InvocationHandler handler = (proxy, method, args) -> {
            if (!method.equals(compute)) {
                // Proxies are equal only to themselves, which keeps comparing functions that contain them simple.
                if (method.getName().equals("hashCode") && args == null) return System.identityHashCode(proxy);
                if (method.getName().equals("equals")) return proxy == args[0];
                try {
                    return method.isDefault() ? InvocationHandler.invokeDefault(proxy, method, args) : method.invoke(inner, args);
                } catch (InvocationTargetException e) {
                    throw e.getCause();
                }
            }
            Column column = COLUMN.get();
            double value = column.memory[slot];
            if (value != value) {
                value = Calls.density(inner, isFlat ? column.flat : args[0]);
                column.memory[slot] = value;
            }
            return value;
        };
        return Proxy.newProxyInstance(loader, new Class<?>[] {type}, handler);
    }

    /** Fills in a column down to `depth` blocks below the ground; further down is all rock. */
    void fill(Blocks.Kind[] kinds, int x, int z, int depth, boolean hasGround) {
        Column column = COLUMN.get();
        column.x = x;
        column.z = z;
        column.flat = Calls.context(x, 0, z);
        if (column.memory.length < memories) column.memory = new double[memories];
        Arrays.fill(column.memory, Double.NaN);
        // The ground is about as high as in the previous column. If not, what is well above that is ground too.
        int start = cells;
        double above = 0;
        int likely = column.ground + Math.max(2, 64 / cellHeight);
        if (hasGround && likely < cells) {
            start = likely;
            above = at(x, start, z);
            if (above <= 0) for (int y = start * cellHeight; y < cells * cellHeight; y += 1) putFluid(kinds, y);
            else start = cells;
        }
        if (start == cells) above = at(x, cells, z);
        int top = Integer.MIN_VALUE;
        for (int cell = start - 1; cell >= 0; cell -= 1) {
            // Up in the sky, every other height will do.
            if (hasGround && top == Integer.MIN_VALUE && above <= 0 && cell > 0) {
                double deeper = at(x, cell - 1, z);
                if (deeper <= 0) {
                    for (int i = cellHeight * 2 - 1; i >= 0; i -= 1) putFluid(kinds, (cell - 1) * cellHeight + i);
                    above = deeper;
                    cell -= 1;
                    continue;
                }
            }
            double below = at(x, cell, z);
            if (above > 0 || below > 0) {
                for (int i = cellHeight - 1; i >= 0; i -= 1) {
                    if (below + (above - below) * i / cellHeight > 0) {
                        int y = cell * cellHeight + i;
                        put(kinds, y, rock);
                        if (top == Integer.MIN_VALUE) {
                            top = y;
                            column.ground = cell;
                        }
                    } else putFluid(kinds, cell * cellHeight + i);
                }
            } else {
                for (int i = cellHeight - 1; i >= 0; i -= 1) putFluid(kinds, cell * cellHeight + i);
            }
            above = below;
            if (hasGround && top != Integer.MIN_VALUE && top - cell * cellHeight >= depth) {
                for (int y = 0; y < cell * cellHeight; y += 1) put(kinds, y, rock);
                return;
            }
        }
    }

    private double at(int x, int cell, int z) {
        return Calls.density(density, Calls.context(x, minY + cell * cellHeight, z));
    }

    private void put(Blocks.Kind[] kinds, int y, Blocks.Kind kind) {
        int at = y + offset;
        if (at >= 0 && at < kinds.length) kinds[at] = kind;
    }

    private void putFluid(Blocks.Kind[] kinds, int y) {
        if (minY + y < seaLevel && fluid.matter == Blocks.FLUID) put(kinds, y, fluid);
    }
}
