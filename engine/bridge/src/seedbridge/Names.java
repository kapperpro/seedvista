package seedbridge;

import java.io.IOException;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Finds Minecraft's classes and members by their official names, whatever the mod loader calls them. */
final class Names {
    final ClassLoader loader;
    /** Official class name -> name at runtime, and the other way round. Empty if they are the same. */
    private final Map<String, String> classes = new HashMap<>();
    private final Map<String, String> officials = new HashMap<>();
    /** "class member" in official names -> names at runtime. */
    private final Map<String, Set<String>> members = new HashMap<>();

    /** `file` has lines "C official runtime" for classes and "M class official runtime" for members. */
    Names(ClassLoader loader, String file) throws IOException {
        this.loader = loader;
        if (file == null) return;
        for (String line : Files.readAllLines(Path.of(file))) {
            String[] part = line.split(" ");
            if (part[0].equals("C")) {
                classes.put(part[1], part[2]);
                officials.put(part[2], part[1]);
            } else {
                members.computeIfAbsent(part[1] + " " + part[2], key -> new HashSet<>()).add(part[3]);
            }
        }
    }

    Class<?> type(String name) {
        String full = "net.minecraft." + name;
        try {
            return Class.forName(classes.getOrDefault(full, full), true, loader);
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("This Minecraft version has no " + name, e);
        }
    }

    private Set<String> runtimeNames(Class<?> owner, String name) {
        Set<String> found = members.get(officials.getOrDefault(owner.getName(), owner.getName()) + " " + name);
        return found == null ? Set.of(name) : found;
    }

    /** All classes and interfaces a class descends from, nearest first. */
    private static List<Class<?>> lineage(Class<?> from) {
        List<Class<?>> result = new ArrayList<>();
        for (Class<?> c = from; c != null; c = c.getSuperclass()) result.add(c);
        ArrayDeque<Class<?>> queue = new ArrayDeque<>(result);
        while (!queue.isEmpty()) {
            for (Class<?> i : queue.poll().getInterfaces()) {
                if (result.contains(i)) continue;
                result.add(i);
                queue.add(i);
            }
        }
        return result;
    }

    private static Method[] methods(Class<?> owner) {
        try {
            return owner.getDeclaredMethods();
        } catch (NoClassDefFoundError e) {
            // Some interfaces mention classes that only exist in the client.
            return new Method[0];
        }
    }

    /** The method with one of these names and as many parameters, or null. */
    private Method find(Class<?> owner, int parameters, String... names) {
        for (String name : names) {
            for (Class<?> c : lineage(owner)) {
                Set<String> wanted = runtimeNames(c, name);
                for (Method method : methods(c)) {
                    if (!wanted.contains(method.getName()) || method.getParameterCount() != parameters || method.isBridge()) continue;
                    method.setAccessible(true);
                    return method;
                }
            }
        }
        return null;
    }

    Method method(Class<?> owner, int parameters, String... names) {
        Method method = find(owner, parameters, names);
        if (method == null) throw new IllegalStateException("This Minecraft version has no " + owner.getSimpleName() + "." + names[0]);
        return method;
    }

    Field field(Class<?> owner, String name) {
        for (Class<?> c : lineage(owner)) {
            Set<String> wanted = runtimeNames(c, name);
            for (Field field : c.getDeclaredFields()) {
                if (!wanted.contains(field.getName())) continue;
                field.setAccessible(true);
                return field;
            }
        }
        throw new IllegalStateException("This Minecraft version has no " + owner.getSimpleName() + "." + name);
    }

    static Constructor<?> constructor(Class<?> owner, int parameters) {
        for (Constructor<?> constructor : owner.getDeclaredConstructors()) {
            if (constructor.getParameterCount() != parameters) continue;
            constructor.setAccessible(true);
            return constructor;
        }
        throw new IllegalStateException(owner.getSimpleName() + " cannot be created");
    }
}
