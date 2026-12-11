package seedbridge;

import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.lang.reflect.Method;

/** Calls made for every block. As constants, the JVM turns them into plain calls. */
final class Fast {
    /** Set before first use. */
    static Method sectionBlock, sectionEmpty;

    private static final class Handles {
        static final MethodHandle BLOCK, EMPTY;

        static {
            try {
                MethodHandles.Lookup lookup = MethodHandles.lookup();
                BLOCK = lookup.unreflect(sectionBlock)
                    .asType(MethodType.methodType(Object.class, Object.class, int.class, int.class, int.class));
                EMPTY = lookup.unreflect(sectionEmpty).asType(MethodType.methodType(boolean.class, Object.class));
            } catch (IllegalAccessException e) {
                throw new IllegalStateException(e);
            }
        }
    }

    static Object block(Object section, int x, int y, int z) {
        try {
            return (Object) Handles.BLOCK.invokeExact(section, x, y, z);
        } catch (Throwable e) {
            throw new IllegalStateException(e);
        }
    }

    static boolean isEmpty(Object section) {
        try {
            return (boolean) Handles.EMPTY.invokeExact(section);
        } catch (Throwable e) {
            throw new IllegalStateException(e);
        }
    }

    private Fast() {}
}
