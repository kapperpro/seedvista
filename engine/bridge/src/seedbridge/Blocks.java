package seedbridge;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Numbers blocks, and tells what they are made of. */
final class Blocks {
    static final int AIR = 0, FLUID = 1, SOLID = 2;

    static final class Kind {
        final int matter, id;

        Kind(int matter, int id) {
            this.matter = matter;
            this.id = id;
        }
    }

    private final Map<Object, Kind> kinds = new ConcurrentHashMap<>();
    private final Map<String, Integer> index = new HashMap<>();
    private final List<String> ids = new ArrayList<>();
    private final List<Integer> colors = new ArrayList<>();
    private final Method isAir, isSolid, fluid, isFluidEmpty, block, holder, name, mapColor;
    private final Field color;

    Blocks(Names names) {
        Class<?> state = names.type("world.level.block.state.BlockState");
        Class<?> type = names.type("world.level.block.Block");
        isAir = names.method(state, 0, "isAir");
        isSolid = names.method(state, 0, "blocksMotion", "isSolid");
        fluid = names.method(state, 0, "getFluidState");
        isFluidEmpty = names.method(names.type("world.level.material.FluidState"), 0, "isEmpty");
        block = names.method(state, 0, "getBlock");
        holder = names.method(type, 0, "builtInRegistryHolder");
        name = names.method(names.type("core.Holder"), 0, "getRegisteredName");
        mapColor = names.method(type, 0, "defaultMapColor");
        color = names.field(names.type("world.level.material.MapColor"), "col");
        register("minecraft:air", 0);
    }

    Kind of(Object state) {
        Kind kind = kinds.get(state);
        return kind != null ? kind : kinds.computeIfAbsent(state, this::examine);
    }

    private Kind examine(Object state) {
        try {
            if ((boolean) isAir.invoke(state)) return new Kind(AIR, 0);
            int matter = (boolean) isSolid.invoke(state) ? SOLID
                : !(boolean) isFluidEmpty.invoke(fluid.invoke(state)) ? FLUID : AIR;
            if (matter == AIR) return new Kind(AIR, 0);
            Object type = block.invoke(state);
            return new Kind(matter, register((String) name.invoke(holder.invoke(type)), color.getInt(mapColor.invoke(type))));
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
    }

    private synchronized int register(String id, int rgb) {
        Integer known = index.get(id);
        if (known != null) return known;
        ids.add(id);
        colors.add(rgb);
        index.put(id, ids.size() - 1);
        return ids.size() - 1;
    }

    synchronized String id(int i) {
        return ids.get(i);
    }

    /** The color on Minecraft's maps. */
    synchronized int color(int i) {
        return colors.get(i);
    }

    /** All blocks met so far. */
    synchronized List<String> ids() {
        return List.copyOf(ids.subList(1, ids.size()));
    }
}
