package seedbridge;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;

/**
 * Works out columns the way the mod Big Globe does for its own distant terrain: far faster than chunks, and unlike
 * Minecraft's `getBaseColumn` with the right blocks on the surface.
 */
final class BigGlobe {
    private final Object generator, level, layer, biomeScript;
    /** By level of detail, and last those for the surface alone. */
    private final Object[] hints = new Object[16];
    static final int SURFACE_ONLY = 15;
    private final MethodHandle newColumn, emit, newList, flatten, blockAt, biomeOf, biomeEntry;
    private final int minY, height;

    /** Fails if the generator is another one, or a version that works in some other way. */
    BigGlobe(Names names, Object generator, Object biomeSource, Object level, int minY, int height) throws ReflectiveOperationException {
        Class<?> type = generator.getClass();
        if (!type.getSimpleName().equals("BigGlobeScriptedChunkGenerator")) throw new IllegalStateException("not Big Globe");
        this.generator = generator;
        this.level = level;
        this.minY = minY;
        this.height = height;
        MethodHandles.Lookup lookup = MethodHandles.lookup();
        Method column = named(type, "newColumn", 4);
        newColumn = lookup.unreflect(column).asType(MethodType.methodType(Object.class, Object.class, Object.class, int.class, int.class, Object.class));

        Class<?> hintType = column.getParameterTypes()[3];
        Constructor<?> newHints = null;
        for (Constructor<?> c : hintType.getConstructors()) if (c.getParameterCount() == 4 && c.getParameterTypes()[2] == int.class) newHints = c;
        Class<?>[] parts = newHints.getParameterTypes();
        Object usage = constant(parts[3], "RAW_GENERATION");
        for (int lod = 0; lod < hints.length; lod += 1) {
            hints[lod] = newHints.newInstance(lod > 0, constant(parts[1], lod > 0 ? "FILL" : "DECORATE"), lod == SURFACE_ONLY ? 0 : lod, usage);
        }

        Object holder = type.getField("layer").get(generator);
        layer = names.method(names.type("core.Holder"), 0, "value").invoke(holder);
        Method emitSegments = named(layer.getClass(), "emitSegments", 5);
        emit = lookup.unreflect(emitSegments).asType(MethodType.genericMethodType(6).changeReturnType(void.class));
        Class<?> list = emitSegments.getParameterTypes()[4];
        newList = lookup.unreflectConstructor(list.getConstructor(int.class, int.class)).asType(MethodType.methodType(Object.class, int.class, int.class));
        Method all = named(list, "flattenBlockStates", 1);
        flatten = all == null ? null : lookup.unreflect(all).asType(MethodType.methodType(Object[].class, Object.class, Object.class));
        blockAt = all != null ? null : lookup.unreflect(named(list, "getBlockState", 1)).asType(MethodType.methodType(Object.class, Object.class, int.class));

        Field script = biomeSource.getClass().getField("script");
        biomeScript = script.get(biomeSource);
        Method get = named(script.getType(), "get", 2);
        biomeOf = lookup.unreflect(get).asType(MethodType.methodType(Object.class, Object.class, Object.class, int.class));
        biomeEntry = lookup.unreflectGetter(get.getReturnType().getField("entry")).asType(MethodType.methodType(Object.class, Object.class));
    }

    private static Method named(Class<?> owner, String name, int parameters) {
        for (Method method : owner.getMethods()) {
            if (method.getName().equals(name) && method.getParameterCount() == parameters && !method.isBridge()) return method;
        }
        return null;
    }

    private static Object constant(Class<?> type, String name) {
        for (Object value : type.getEnumConstants()) if (((Enum<?>) value).name().equals(name)) return value;
        throw new IllegalStateException(type + " has no " + name);
    }

    /** What a column is worked out from. Not to be shared between threads. */
    Object column(int x, int z, int lod) throws Throwable {
        return (Object) newColumn.invokeExact(generator, level, x, z, hints[lod]);
    }

    /** Fills in the blocks of a column, whose steepness depends on three neighbours. */
    void fill(Blocks blocks, Blocks.Kind[] kinds, Object column, Object besideX, Object besideZ, Object diagonal) throws Throwable {
        Object list = (Object) newList.invokeExact(minY, minY + height);
        emit.invokeExact(layer, column, besideX, besideZ, diagonal, list);
        Object[] states = flatten == null ? null : (Object[]) flatten.invokeExact(list, column);
        Object lastState = null;
        Blocks.Kind lastKind = null;
        for (int i = 0; i < kinds.length; i += 1) {
            Object state = states == null ? (Object) blockAt.invokeExact(list, minY + i) : i < states.length ? states[i] : null;
            if (state != lastState) {
                lastState = state;
                lastKind = state == null ? null : blocks.of(state);
            }
            kinds[i] = lastKind;
        }
    }

    /** The biome, as Minecraft's holder. */
    Object biome(Object column, int y) throws Throwable {
        return (Object) biomeEntry.invokeExact((Object) biomeOf.invokeExact(biomeScript, column, y));
    }
}
