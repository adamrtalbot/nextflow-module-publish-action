/*
 * Module: testorg/hello
 * TODO: rename the process, replace the example input/output, and implement the script.
 */

process HELLO {
    input:
    val greeting

    output:
    stdout

    script:
    """
    echo '${greeting}'
    """
}
