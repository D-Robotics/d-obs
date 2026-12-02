/* SPDX-License-Identifier: Apache-2.0
 * Narrow compatibility for the qualified IMX415 host-2 GPIO351 udev race.
 * Only retries real O_WRONLY opens that actually returned EACCES. It never
 * changes permissions, generates a descriptor or intercepts SDK/ISP results.
 * Loaded explicitly before the SDK, with exact daemon-side binary bindings. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <stdarg.h>
#include <stdlib.h>
#ifndef X5W_GPIO_RETRY_TEST
#include <dlfcn.h>
#include <pthread.h>
#endif

typedef int (*x5w_open_fn)(const char *, int, ...);
#ifndef X5W_GPIO_CLOCK_NS
static uint64_t gpio_clock_ns(void)
{
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now)) return 0;
    return (uint64_t)now.tv_sec * UINT64_C(1000000000) + now.tv_nsec;
}
#define X5W_GPIO_CLOCK_NS gpio_clock_ns
#endif
#ifndef X5W_GPIO_PAUSE
static void gpio_pause(void)
{
    struct timespec delay = { .tv_sec = 0, .tv_nsec = 1000000 };
    (void)nanosleep(&delay, NULL);
}
#define X5W_GPIO_PAUSE gpio_pause
#endif
#ifndef X5W_GPIO_LOG
#define X5W_GPIO_LOG(field, attempts, elapsed, ok) \
    fprintf(stderr, "x5w_gpio_permission_wait pin=351 field=%s attempts=%u elapsed_ms=%llu opened=%d\n", \
        field, attempts, (unsigned long long)((elapsed) / 1000000), ok)
#endif

static _Thread_local uint64_t gpio_deadlines[2];
void x5w_gpio_permission_wait_begin(void)
{
    gpio_deadlines[0] = gpio_deadlines[1] = 0;
}

static int gpio_open_qualified(x5w_open_fn actual, const char *path, int flags, mode_t mode, int enabled)
{
    if (!actual) { errno = ENOSYS; return -1; }
    int fd = actual(path, flags, mode);
    int error = errno;
    int index = -1;
    if (enabled && path && (flags & O_ACCMODE) == O_WRONLY && !(flags & O_CREAT)) {
        if (!strcmp(path, "/sys/class/gpio/gpio351/direction")) index = 0;
        else if (!strcmp(path, "/sys/class/gpio/gpio351/value")) index = 1;
    }
    if (index < 0) { errno = error; return fd; }
    if (fd >= 0) { gpio_deadlines[index] = 0; errno = error; return fd; }
    if (error != EACCES) { errno = error; return fd; }
    uint64_t start = X5W_GPIO_CLOCK_NS();
    if (!start) { errno = error; return fd; }
    if (!gpio_deadlines[index]) gpio_deadlines[index] = start + UINT64_C(3000000000);
    /* Share this deadline across the SDK's own repeated open calls. A denied
     * file cannot turn 100 SDK retries into 100 separate multi-second waits.
     * A real successful open or explicit new start resets the budget. */
    if (start >= gpio_deadlines[index]) { errno = error; return fd; }
    unsigned attempts = 0;
    while (fd < 0 && error == EACCES && X5W_GPIO_CLOCK_NS() < gpio_deadlines[index]) {
        X5W_GPIO_PAUSE();
        fd = actual(path, flags, mode); error = errno; ++attempts;
    }
    if (fd >= 0) gpio_deadlines[index] = 0;
    X5W_GPIO_LOG(index == 0 ? "direction" : "value", attempts, X5W_GPIO_CLOCK_NS() - start, fd >= 0);
    errno = error;
    return fd;
}

#ifndef X5W_GPIO_RETRY_TEST
static pthread_once_t once = PTHREAD_ONCE_INIT;
static x5w_open_fn original_open, original_open64;
static int qualified;
static void resolve_open(void)
{
    original_open = (x5w_open_fn)dlsym(RTLD_NEXT, "open");
    original_open64 = (x5w_open_fn)dlsym(RTLD_NEXT, "open64");
    const char *policy = getenv("RDK_X5_GPIO_PERMISSION_WAIT");
    qualified = policy && !strcmp(policy, "imx415-host2-gpio351-3000ms-v1");
}
static mode_t get_mode(int flags, va_list ap)
{
    return (flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE ? va_arg(ap, mode_t) : 0;
}
int open(const char *path, int flags, ...)
{
    va_list ap; va_start(ap, flags); mode_t mode = get_mode(flags, ap); va_end(ap);
    pthread_once(&once, resolve_open);
    return gpio_open_qualified(original_open, path, flags, mode, qualified);
}
int open64(const char *path, int flags, ...)
{
    va_list ap; va_start(ap, flags); mode_t mode = get_mode(flags, ap); va_end(ap);
    pthread_once(&once, resolve_open);
    return gpio_open_qualified(original_open64, path, flags, mode, qualified);
}
#endif
